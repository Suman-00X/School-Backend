import { and, eq, ilike, or } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { assertUnreferenced, deletingRefused } from "../../../../common/database/references.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { sum } from "../../../../common/money/money.js";
import { nextCode, pad } from "../../../../common/sequences/sequence.service.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { leaveRequestService } from "../../leaves/index.js";
import { staffAttendanceService } from "../../staff-attendance/index.js";
import { STAFF_ATTENDANCE_STATUSES } from "../../shared/constants/hr.constants.js";
import { employeeDirectory } from "../../shared/services/employeeDirectory.service.js";
import { workCalendar } from "../../shared/services/workCalendar.service.js";
import { maskSensitive } from "../../shared/utils/mask.util.js";
import { lockKey } from "../../shared/utils/locks.util.js";
import { arrearsLines, computeArrears, computePayslip } from "../../shared/utils/payrollMath.util.js";
import { monthBounds, monthLabel, monthOf, monthRangeLabel } from "../../shared/utils/period.util.js";
import { payrollRuns, payslips } from "../models/payroll.schema.js";
import {
  payrollRunRepository,
  payslipRepository,
  salaryArrearsRepository
} from "../repositories/payroll.repository.js";
import { employeeSalaryService } from "./employeeSalary.service.js";
import { groupBy } from "../../../../common/utils/collection.util.js";

/* ?search= on a run's payslips: case-insensitive part of the employee's name or code, the
   payslip number or the designation (LIKE wildcards in the input match literally) */
const matchesSearch = search => {
  if (!search) return undefined;
  const pattern = `%${search.replace(/[\\%_]/g, char => `\\${char}`)}%`;
  return or(
    ...[payslips.employeeName, payslips.employeeCode, payslips.payslipNumber, payslips.designation].map(column =>
      ilike(column, pattern)
    )
  );
};

/* B13: arrears this run pays, taken for it (paid once: arrears another run holds, or already
   paid, are left out). Recomputed from the finalized payslips on every calculation.
   -> Map userId -> { earnings, deductions } lines for computePayslip */
const takeArrears = async (ctx, run, month, userIds, tx) => {
  await salaryArrearsRepository.release(ctx.tenantId, run.id, { dbc: tx });
  const payable = await salaryArrearsRepository.payableBy(ctx.tenantId, run.id, month.start, userIds, { dbc: tx });
  const revisions = new Map(
    (
      await employeeSalaryService.findManyByIds(
        ctx,
        payable.map(a => a.salaryId),
        { dbc: tx }
      )
    ).map(revision => [revision.id, revision])
  );
  const byUser = new Map();
  for (const due of payable) {
    const slips = await payslipRepository.finalizedOf(ctx.tenantId, due.userId, due.fromMonth, due.toMonth, {
      dbc: tx
    });
    const arrears = computeArrears(revisions.get(due.salaryId), slips);
    if (arrears.amount <= 0) continue;
    if (!(await salaryArrearsRepository.claim(ctx.tenantId, due.id, run.id, arrears.amount, { dbc: tx }))) continue;
    const lines = arrearsLines({ ...due, label: monthRangeLabel(due.fromMonth, due.toMonth), arrears });
    const held = byUser.get(due.userId) ?? { earnings: [], deductions: [] };
    byUser.set(due.userId, {
      earnings: [...held.earnings, ...lines.earnings],
      deductions: [...held.deductions, ...lines.deductions]
    });
  }
  return byUser;
};

/* Compute and store every payslip of a draft run, inside the caller's transaction.
   Paid: each active employee with a salary revision effective on the 1st of the month.
   -> { withoutSalary: [{ userId, name }] } (active employees left out) */
const computeRun = async (ctx, run, tx) => {
  const month = monthBounds(run.month);
  const employees = await employeeDirectory.list(ctx);
  const salaries = await employeeSalaryService.effectiveOn(ctx, month.start, { dbc: tx });
  const marks = groupBy(await staffAttendanceService.inRange(ctx, month.start, month.end, { dbc: tx }), m => m.userId);
  const leaves = groupBy(
    await leaveRequestService.approvedInRange(ctx, month.start, month.end, { dbc: tx }),
    l => l.request.userId
  );

  const arrears = await takeArrears(
    ctx,
    run,
    month,
    employees.map(employee => employee.userId).filter(userId => salaries.has(userId)),
    tx
  );

  const rows = [];
  const withoutSalary = [];
  for (const employee of employees) {
    const salary = salaries.get(employee.userId);
    if (!salary) {
      withoutSalary.push({ userId: employee.userId, name: employee.name });
      continue;
    }
    rows.push({
      runId: run.id,
      userId: employee.userId,
      month: run.month,
      salaryId: salary.id,
      employeeName: employee.name,
      employeeCode: employee.employeeCode,
      role: employee.role,
      designation: employee.designation,
      ...computePayslip({
        salary,
        month,
        marks: marks.get(employee.userId) ?? [],
        leaves: leaves.get(employee.userId) ?? [],
        arrears: arrears.get(employee.userId)
      }),
      bankAccountMasked: maskSensitive(salary.bankAccountNumber),
      bankIfsc: salary.bankIfsc,
      panMasked: maskSensitive(salary.panNumber)
    });
  }

  await payslipRepository.upsertMany(ctx.tenantId, rows, { dbc: tx });
  await payslipRepository.deleteOthers(
    ctx.tenantId,
    run.id,
    rows.map(row => row.userId),
    { dbc: tx }
  );
  await payrollRunRepository.update(
    ctx.tenantId,
    run.id,
    {
      employeeCount: rows.length,
      totalGross: sum(rows.map(row => row.grossPay)),
      totalDeductions: sum(rows.map(row => row.totalDeductions)),
      totalNet: sum(rows.map(row => row.netPay)),
      computedAt: new Date()
    },
    { dbc: tx }
  );
  return { withoutSalary };
};

/* U17: working days of the run's month, up to today, its payslips have no attendance mark for.
   A day with no mark is paid, so finalizing pays for it. Days still ahead can't be marked yet,
   so they are not counted (N4). -> { workingDays, days, employees } (workingDays: the month's;
   days: summed over payslips; employees: payslips with at least one such day) */
const unmarkedOf = async (ctx, run) => {
  const month = monthBounds(run.month);
  const [calendar, slips, today] = await Promise.all([
    workCalendar.workingDays(ctx, month.start, month.end),
    payslipRepository.attendanceInRun(ctx.tenantId, run.id),
    tenantToday(ctx.tenantId)
  ]);
  const workingDays = calendar.days.length;
  const markable = calendar.days.filter(day => day <= today).length;
  let days = 0;
  let employees = 0;
  for (const slip of slips) {
    const marked = STAFF_ATTENDANCE_STATUSES.reduce(
      (total, status) => total + Number(slip.attendance?.[status] ?? 0),
      0
    );
    const missing = Math.max(0, markable - marked);
    days += missing;
    if (missing) employees++;
  }
  return { workingDays, days, employees };
};

const findRun = async (ctx, runId) => {
  const run = await payrollRunRepository.findById(ctx.tenantId, runId);
  if (!run) throw notFound("Payroll run");
  return run;
};

/* Lock a run that must still be a draft */
const lockDraft = async (ctx, runId, tx, action) => {
  const run = await payrollRunRepository.lockForUpdate(ctx.tenantId, runId, { dbc: tx });
  if (!run) throw notFound("Payroll run");
  if (run.status === "FINALIZED") {
    throw conflict(`Payroll for ${monthLabel(run.month)} is finalized; it can no longer be ${action}`);
  }
  return run;
};

export const payrollRunService = {
  /* A DRAFT run for a month (one per school per month) with every payslip computed */
  create: async (ctx, { month, notes }) => {
    if (month > monthOf(await tenantToday(ctx.tenantId))) {
      throw unprocessable(`Payroll for ${monthLabel(month)} cannot be run yet: the month has not started`);
    }
    /* A run pays each employee by the salary in force on the 1st, so a month before the first
       salary pays no one (N3: a run for long before the school existed was accepted) */
    const first = await employeeSalaryService.firstMonth(ctx);
    if (!first) {
      throw unprocessable(`Payroll for ${monthLabel(month)} has no one to pay: no employee has a salary yet`);
    }
    if (month < first) {
      throw unprocessable(
        `Payroll for ${monthLabel(month)} has no one to pay: the first salary starts in ${monthLabel(first)}`
      );
    }
    if (await payrollRunRepository.exists(ctx.tenantId, [eq(payrollRuns.month, month)])) {
      throw conflict(`A payroll run for ${monthLabel(month)} already exists`);
    }
    const { start, end } = monthBounds(month);
    const { runId, withoutSalary } = await transaction(async tx => {
      const run = await payrollRunRepository.create(
        ctx.tenantId,
        { month, periodStart: start, periodEnd: end, notes, createdBy: ctx.userId },
        { dbc: tx }
      );
      return { runId: run.id, ...(await computeRun(ctx, run, tx)) };
    });
    return { ...(await payrollRunService.getById(ctx, runId)), withoutSalary };
  },

  /* Recompute a draft from current salaries, attendance and leave */
  recalculate: async (ctx, runId) => {
    const { withoutSalary } = await transaction(async tx =>
      computeRun(ctx, await lockDraft(ctx, runId, tx, "recalculated"), tx)
    );
    return { ...(await payrollRunService.getById(ctx, runId)), withoutSalary };
  },

  /* Lock the run: payslips get their numbers and become immutable; employees can see them.
     Arrears on its payslips are paid. */
  finalize: async (ctx, runId) => {
    await transaction(async tx => {
      /* Serialized with salary revisions, which may not start in a finalized month */
      await lockKey(tx, "payroll-close", ctx.tenantId);
      const run = await lockDraft(ctx, runId, tx, "finalized again");
      const slips = await payslipRepository.inRun(ctx.tenantId, runId, { dbc: tx });
      if (!slips.length) throw unprocessable(`Payroll for ${monthLabel(run.month)} has no payslips to finalize`);

      const compact = run.month.replace("-", "");
      for (const slip of slips) {
        const number = await nextCode(ctx.tenantId, `PAYSLIP-${run.month}`, n => `PSL-${compact}-${pad(n, 4)}`, {
          dbc: tx
        });
        await payslipRepository.setNumber(ctx.tenantId, slip.id, number, { dbc: tx });
      }
      await salaryArrearsRepository.markPaid(ctx.tenantId, runId, { dbc: tx });
      await payrollRunRepository.update(
        ctx.tenantId,
        runId,
        { status: "FINALIZED", finalizedBy: ctx.userId, finalizedAt: new Date() },
        { dbc: tx }
      );
    });
    return payrollRunService.getById(ctx, runId);
  },

  /* AUD-052: delete a draft run made by mistake (the wrong month), with its draft payslips.
     Arrears it held are freed for the next run. A finalized run stays: its payslips are
     numbered and employees see them. */
  remove: async (ctx, runId) => {
    let label = "This payroll run";
    try {
      return await transaction(async tx => {
        const run = await lockDraft(ctx, runId, tx, "deleted");
        label = `Payroll for ${monthLabel(run.month)}`;
        await salaryArrearsRepository.release(ctx.tenantId, runId, { dbc: tx });
        const slips = await payslipRepository.inRun(ctx.tenantId, runId, { dbc: tx });
        for (const slip of slips) await assertUnreferenced(tx, "payslips", slip.id, { what: label });
        await assertUnreferenced(tx, "payroll_runs", runId, { what: label, except: ["payslips"] });
        await tx.delete(payslips).where(and(eq(payslips.tenantId, ctx.tenantId), eq(payslips.runId, runId)));
        return payrollRunRepository.hardDelete(ctx.tenantId, runId, { dbc: tx });
      });
    } catch (error) {
      throw deletingRefused(error, label);
    }
  },

  list: (ctx, { page, limit, status }) =>
    payrollRunRepository.list(ctx.tenantId, {
      page,
      limit,
      conditions: [status && eq(payrollRuns.status, status)].filter(Boolean)
    }),

  getById: async (ctx, runId) => {
    const run = await findRun(ctx, runId);
    return { ...run, monthLabel: monthLabel(run.month), unmarked: await unmarkedOf(ctx, run) };
  },

  payslips: async (ctx, runId, { page, limit, search }) => {
    await findRun(ctx, runId);
    return payslipRepository.list(ctx.tenantId, {
      page,
      limit,
      conditions: [eq(payslips.runId, runId), matchesSearch(search)].filter(Boolean)
    });
  }
};
