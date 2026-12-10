import { desc, eq, inArray, lte } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { employeeDirectory } from "../../shared/services/employeeDirectory.service.js";
import { payrollLock } from "../../shared/services/payrollLock.service.js";
import { lockKey } from "../../shared/utils/locks.util.js";
import { maskSensitive, sealSensitive } from "../../shared/utils/mask.util.js";
import { computeArrears } from "../../shared/utils/payrollMath.util.js";
import { addMonths, monthLabel, monthOf, monthRangeLabel } from "../../shared/utils/period.util.js";
import { employeeSalaries } from "../models/payroll.schema.js";
import {
  employeeSalaryRepository,
  payslipRepository,
  salaryArrearsRepository
} from "../repositories/payroll.repository.js";
import { salaryComponentService } from "./salaryComponent.service.js";

const COMPONENT_COLUMNS = { id: true, code: true, name: true, kind: true, calculation: true };

const withDetails = {
  lines: { with: { component: { columns: COMPONENT_COLUMNS } } },
  user: { columns: { id: true, firstName: true, lastName: true, role: true } },
  /* Arrears it owes for finalized months, and the run that pays them */
  arrears: {
    columns: { id: true, fromMonth: true, toMonth: true, amount: true, paidAt: true },
    with: { run: { columns: { id: true, month: true, status: true } } }
  }
};

/* Bank account and PAN never leave the API unmasked */
const masked = salary =>
  salary && {
    ...salary,
    bankAccountNumber: maskSensitive(salary.bankAccountNumber),
    panNumber: maskSensitive(salary.panNumber)
  };

/* isCurrent: the revision is the one in force today for its employee (their current salary) */
const withCurrentFlag = async (ctx, rows, today) => {
  if (!rows.length) return rows;
  const userIds = [...new Set(rows.map(row => row.userId))];
  const current = new Set(
    (await employeeSalaryRepository.inForceIds(ctx.tenantId, today, { userIds })).map(row => row.id)
  );
  return rows.map(row => ({ ...row, isCurrent: current.has(row.id) }));
};

/* Fill each line's value from the component default, and check percents */
const resolveLines = async (ctx, lines) => {
  const components = await salaryComponentService.findManyByIds(
    ctx,
    lines.map(line => line.componentId)
  );
  const byId = new Map(components.map(component => [component.id, component]));
  return lines.map(line => {
    const component = byId.get(line.componentId);
    if (!component)
      throw unprocessable(`componentId ${line.componentId} does not refer to an existing salary component`);
    const value = line.value ?? component.defaultValue;
    if (component.calculation === "PERCENT_OF_BASIC" && value > 100) {
      throw unprocessable(`${component.name} is a percent of basic; its value must be between 0 and 100`);
    }
    return { componentId: component.id, value };
  });
};

/* B13: a finalized month's payslips are issued, so no revision may start in it (or before
   it): the salary history would disagree with them and the difference would never be paid.
   A raise for those months is a revision from the next open month with arrears. */
const assertMonthOpen = async (ctx, effectiveFrom, dbc) => {
  const closed = await payrollLock.lastFinalizedMonth(ctx, { dbc });
  if (closed && monthOf(effectiveFrom) <= closed) {
    throw unprocessable(
      `Payroll for ${monthLabel(closed)} is finalized: start the revision in ${monthLabel(addMonths(closed, 1))} or later, and pay arrears for the finalized months`
    );
  }
  return closed;
};

/* Arrears from `arrearsFrom` up to the last finalized month: the revision must start right
   after it, the months must not already carry arrears, and the new salary must pay more.
   -> { fromMonth, toMonth, label, months, earning, deduction, amount } */
const arrearsFor = async (ctx, { userId, effectiveFrom, monthlyBasic, lines }, arrearsFrom, closed, dbc) => {
  const effectiveMonth = monthOf(effectiveFrom);
  if (!closed || addMonths(closed, 1) !== effectiveMonth) {
    throw unprocessable(
      closed
        ? `Arrears are paid for finalized months: a revision with arrears starts in ${monthLabel(addMonths(closed, 1))}, the month after the last finalized payroll`
        : "Arrears are paid for finalized months, and no payroll is finalized yet"
    );
  }
  const toMonth = closed;
  const [taken] = await salaryArrearsRepository.overlapping(ctx.tenantId, userId, arrearsFrom, toMonth, { dbc });
  if (taken) {
    throw unprocessable(
      `Arrears for ${monthRangeLabel(taken.fromMonth, taken.toMonth)} are already set up with an earlier revision; pay arrears from ${monthLabel(addMonths(taken.toMonth, 1))} or later`
    );
  }
  const slips = await payslipRepository.finalizedOf(ctx.tenantId, userId, arrearsFrom, toMonth, { dbc });
  const label = monthRangeLabel(arrearsFrom, toMonth);
  if (slips[0]?.month !== arrearsFrom) {
    throw unprocessable(
      `This employee has no finalized payslip for ${monthLabel(arrearsFrom)}: pay arrears from a month that has one`
    );
  }

  const components = new Map(
    (
      await salaryComponentService.findManyByIds(
        ctx,
        lines.map(line => line.componentId)
      )
    ).map(component => [component.id, component])
  );
  const salary = {
    monthlyBasic,
    lines: lines.map(line => ({ ...line, component: components.get(line.componentId) }))
  };
  const arrears = computeArrears(salary, slips);
  if (arrears.amount <= 0) {
    throw unprocessable(`The new salary pays no more than the payslips of ${label}: there are no arrears to pay`);
  }
  return { fromMonth: arrearsFrom, toMonth, label, ...arrears };
};

export const employeeSalaryService = {
  /* A new revision. Bank details not sent are carried over from the latest revision.
     arrearsFrom ("2026-09"): also pay what the finalized months from then would have paid
     more under this salary, once, with the next payroll run (B13).
     dryRun: check everything and preview the arrears; nothing is saved. */
  create: async (ctx, { userId, effectiveFrom, lines, arrearsFrom, dryRun = false, ...details }) => {
    if (!(await employeeDirectory.find(ctx, userId))) throw unprocessable("userId is not an active employee");
    const resolved = await resolveLines(ctx, lines);
    const duplicate = await employeeSalaryRepository.exists(ctx.tenantId, [
      eq(employeeSalaries.userId, userId),
      eq(employeeSalaries.effectiveFrom, effectiveFrom)
    ]);
    if (duplicate) throw conflict(`This employee already has a salary revision effective ${effectiveFrom}`);

    const preview = async dbc => {
      const closed = await assertMonthOpen(ctx, effectiveFrom, dbc);
      return arrearsFrom
        ? arrearsFor(
            ctx,
            { userId, effectiveFrom, monthlyBasic: details.monthlyBasic, lines: resolved },
            arrearsFrom,
            closed,
            dbc
          )
        : null;
    };
    if (dryRun) {
      return { dryRun: true, userId, effectiveFrom, monthlyBasic: details.monthlyBasic, arrears: await preview() };
    }

    const [previous] = await employeeSalaryRepository.findMany(ctx.tenantId, {
      conditions: [eq(employeeSalaries.userId, userId)],
      orderBy: desc(employeeSalaries.effectiveFrom)
    });
    const carried = ["bankAccountNumber", "bankIfsc", "panNumber"].map(key => [key, details[key] ?? previous?.[key]]);
    const sealed = Object.fromEntries(carried);
    sealed.bankAccountNumber = sealSensitive(sealed.bankAccountNumber);
    sealed.panNumber = sealSensitive(sealed.panNumber);

    const { salaryId, arrears } = await transaction(async tx => {
      /* Serialized with finalization: a month cannot close between the check and the insert */
      await lockKey(tx, "payroll-close", ctx.tenantId);
      const arrears = await preview(tx);
      const salary = await employeeSalaryRepository.create(
        ctx.tenantId,
        { ...details, ...sealed, userId, effectiveFrom, createdBy: ctx.userId },
        { dbc: tx }
      );
      await employeeSalaryRepository.insertLines(ctx.tenantId, salary.id, resolved, { dbc: tx });
      if (arrears) {
        await salaryArrearsRepository.create(
          ctx.tenantId,
          { salaryId: salary.id, userId, fromMonth: arrears.fromMonth, toMonth: arrears.toMonth },
          { dbc: tx }
        );
      }
      return { salaryId: salary.id, arrears };
    });
    /* arrearsDue: the arrears as they stand today (the paying run recomputes them) */
    return { ...(await employeeSalaryService.getById(ctx, salaryId)), arrearsDue: arrears };
  },

  /* Each revision says whether it is the employee's current salary (isCurrent);
     ?current=true lists only those, one per employee */
  list: async (ctx, { page, limit, userId, current }) => {
    const today = await tenantToday(ctx.tenantId);
    const result = await employeeSalaryRepository.list(ctx.tenantId, {
      page,
      limit,
      with: withDetails,
      conditions: [
        userId && eq(employeeSalaries.userId, userId),
        current && inArray(employeeSalaries.id, employeeSalaryRepository.inForceIds(ctx.tenantId, today))
      ].filter(Boolean)
    });
    return { ...result, rows: (await withCurrentFlag(ctx, result.rows, today)).map(masked) };
  },

  getById: async (ctx, salaryId) => {
    const salary = await employeeSalaryRepository.findById(ctx.tenantId, salaryId, { with: withDetails });
    if (!salary) throw notFound("Salary revision");
    const [flagged] = await withCurrentFlag(ctx, [salary], await tenantToday(ctx.tenantId));
    return masked(flagged);
  },

  /* For payroll (unmasked): each employee's latest revision effective on `date` -> Map userId -> revision */
  /* For payroll (unmasked): revisions by id, with their lines */
  findManyByIds: (ctx, ids, { dbc } = {}) =>
    ids.length
      ? employeeSalaryRepository.findMany(ctx.tenantId, {
          conditions: [inArray(employeeSalaries.id, ids)],
          with: { lines: { with: { component: { columns: COMPONENT_COLUMNS } } } },
          dbc
        })
      : [],

  /* The first month any salary takes effect ("YYYY-MM"), or null when no one has a salary */
  firstMonth: async ctx => (await employeeSalaryRepository.firstEffectiveFrom(ctx.tenantId))?.slice(0, 7) ?? null,

  effectiveOn: async (ctx, date, { dbc } = {}) => {
    const revisions = await employeeSalaryRepository.findMany(ctx.tenantId, {
      conditions: [lte(employeeSalaries.effectiveFrom, date)],
      orderBy: [desc(employeeSalaries.effectiveFrom), desc(employeeSalaries.createdAt)],
      with: { lines: { with: { component: { columns: COMPONENT_COLUMNS } } } },
      dbc
    });
    const latest = new Map();
    for (const revision of revisions) if (!latest.has(revision.userId)) latest.set(revision.userId, revision);
    return latest;
  }
};
