import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { and, asc, desc, eq, gte, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import {
  employeeSalaries,
  employeeSalaryLines,
  payrollRuns,
  payslips,
  salaryArrears,
  salaryComponents
} from "../models/payroll.schema.js";
import { excluded } from "../../../../common/database/sql.js";

export const salaryComponentRepository = createRepository({
  table: salaryComponents,
  queryKey: "salaryComponents",
  orderBy: [asc(salaryComponents.kind), asc(salaryComponents.code)]
});

export const employeeSalaryRepository = {
  ...createRepository({
    table: employeeSalaries,
    queryKey: "employeeSalaries",
    orderBy: [desc(employeeSalaries.effectiveFrom), desc(employeeSalaries.createdAt)]
  }),

  /* Ids of each employee's revision in force on `day` (the latest effective on or before it),
     optionally for some employees only. A query: await it, or use it as a subquery. */
  inForceIds: (tenantId, day, { userIds } = {}) =>
    db
      .selectDistinctOn([employeeSalaries.userId], { id: employeeSalaries.id })
      .from(employeeSalaries)
      .where(
        scoped(
          employeeSalaries,
          tenantId,
          lte(employeeSalaries.effectiveFrom, day),
          userIds && inArray(employeeSalaries.userId, userIds)
        )
      )
      .orderBy(employeeSalaries.userId, desc(employeeSalaries.effectiveFrom), desc(employeeSalaries.createdAt)),

  /* The earliest day any salary takes effect ("YYYY-MM-DD"), or null when there is none */
  firstEffectiveFrom: async tenantId => {
    const [row] = await db
      .select({ first: sql`min(${employeeSalaries.effectiveFrom})::text` })
      .from(employeeSalaries)
      .where(scoped(employeeSalaries, tenantId));
    return row?.first ?? null;
  },

  insertLines: (tenantId, salaryId, lines, { dbc = db } = {}) =>
    lines.length ? dbc.insert(employeeSalaryLines).values(lines.map(line => ({ ...line, salaryId, tenantId }))) : null,

  /* Revisions using a component -> count */
  countUsingComponent: async (tenantId, componentId) => {
    const [row] = await db
      .select({ revisions: sql`count(distinct ${employeeSalaryLines.salaryId})`.mapWith(Number) })
      .from(employeeSalaryLines)
      .innerJoin(employeeSalaries, eq(employeeSalaries.id, employeeSalaryLines.salaryId))
      .where(
        and(
          scoped(employeeSalaryLines, tenantId, eq(employeeSalaryLines.componentId, componentId)),
          eq(employeeSalaries.isActive, true)
        )
      );
    return row?.revisions ?? 0;
  },

  /* Revisions using each of the components -> Map componentId -> count (absent: 0) */
  countsUsingComponents: async (tenantId, componentIds) => {
    if (!componentIds.length) return new Map();
    const rows = await db
      .select({
        componentId: employeeSalaryLines.componentId,
        revisions: sql`count(distinct ${employeeSalaryLines.salaryId})`.mapWith(Number)
      })
      .from(employeeSalaryLines)
      .innerJoin(employeeSalaries, eq(employeeSalaries.id, employeeSalaryLines.salaryId))
      .where(
        and(
          scoped(employeeSalaryLines, tenantId, inArray(employeeSalaryLines.componentId, componentIds)),
          eq(employeeSalaries.isActive, true)
        )
      )
      .groupBy(employeeSalaryLines.componentId);
    return new Map(rows.map(row => [row.componentId, row.revisions]));
  }
};

export const payrollRunRepository = {
  ...createRepository({ table: payrollRuns, queryKey: "payrollRuns", orderBy: desc(payrollRuns.month) }),

  /* Lock a run for the rest of the transaction (recalculation, finalization) */
  lockForUpdate: async (tenantId, runId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(payrollRuns)
      .where(scoped(payrollRuns, tenantId, eq(payrollRuns.id, runId)))
      .for("update");
    return row ?? null;
  }
};

export const payslipRepository = {
  ...createRepository({
    table: payslips,
    queryKey: "payslips",
    orderBy: [asc(payslips.employeeName), asc(payslips.userId)]
  }),

  /* Write a run's payslips: one per employee, ids kept stable across recalculations */
  upsertMany: (tenantId, rows, { dbc }) =>
    rows.length
      ? dbc
          .insert(payslips)
          .values(rows.map(row => ({ ...row, tenantId, isActive: true })))
          .onConflictDoUpdate({
            target: [payslips.runId, payslips.userId],
            set: Object.fromEntries(
              [
                "salaryId",
                "employeeName",
                "employeeCode",
                "role",
                "designation",
                "daysInMonth",
                "paidDays",
                "lopDays",
                "attendance",
                "monthlyBasic",
                "earnings",
                "deductions",
                "totalEarnings",
                "lopAmount",
                "grossPay",
                "totalDeductions",
                "netPay",
                "bankAccountMasked",
                "bankIfsc",
                "panMasked"
              ]
                .map(key => [key, excluded(payslips[key])])
                .concat([
                  ["isActive", true],
                  ["updatedAt", new Date()]
                ])
            )
          })
      : null,

  /* Remove a draft run's payslips for employees no longer paid in it */
  deleteOthers: (tenantId, runId, keepUserIds, { dbc }) =>
    dbc
      .delete(payslips)
      .where(
        and(
          eq(payslips.tenantId, tenantId),
          eq(payslips.runId, runId),
          keepUserIds.length ? notInArray(payslips.userId, keepUserIds) : undefined
        )
      ),

  /* Ids of the tenant's finalized runs (as a subquery) */
  finalizedRunIds: tenantId =>
    db
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(scoped(payrollRuns, tenantId, eq(payrollRuns.status, "FINALIZED"))),

  setNumber: (tenantId, payslipId, payslipNumber, { dbc }) =>
    dbc
      .update(payslips)
      .set({ payslipNumber })
      .where(and(eq(payslips.tenantId, tenantId), eq(payslips.id, payslipId))),

  /* An employee's payslips of finalized runs from one month to another, oldest first */
  finalizedOf: (tenantId, userId, fromMonth, toMonth, { dbc = db } = {}) =>
    dbc
      .select({
        month: payslips.month,
        payslipNumber: payslips.payslipNumber,
        daysInMonth: payslips.daysInMonth,
        lopDays: payslips.lopDays,
        grossPay: payslips.grossPay,
        totalDeductions: payslips.totalDeductions,
        earnings: payslips.earnings,
        deductions: payslips.deductions
      })
      .from(payslips)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
      .where(
        and(
          scoped(payslips, tenantId, eq(payslips.userId, userId), gte(payslips.month, fromMonth)),
          lte(payslips.month, toMonth),
          eq(payrollRuns.status, "FINALIZED")
        )
      )
      .orderBy(asc(payslips.month)),

  inRun: (tenantId, runId, { dbc = db } = {}) =>
    dbc
      .select({ id: payslips.id, userId: payslips.userId })
      .from(payslips)
      .where(scoped(payslips, tenantId, eq(payslips.runId, runId)))
      .orderBy(asc(payslips.employeeName), asc(payslips.userId)),

  /* Each payslip's attendance counts as computed ({ PRESENT: 3, ... }) */
  attendanceInRun: (tenantId, runId, { dbc = db } = {}) =>
    dbc
      .select({ userId: payslips.userId, attendance: payslips.attendance })
      .from(payslips)
      .where(scoped(payslips, tenantId, eq(payslips.runId, runId)))
};

export const salaryArrearsRepository = {
  ...createRepository({ table: salaryArrears, queryKey: "salaryArrears", orderBy: asc(salaryArrears.fromMonth) }),

  /* An employee's arrears covering any month from `fromMonth` to `toMonth` */
  overlapping: (tenantId, userId, fromMonth, toMonth, { dbc = db } = {}) =>
    dbc
      .select({ fromMonth: salaryArrears.fromMonth, toMonth: salaryArrears.toMonth })
      .from(salaryArrears)
      .where(
        scoped(
          salaryArrears,
          tenantId,
          eq(salaryArrears.userId, userId),
          lte(salaryArrears.fromMonth, toMonth),
          gte(salaryArrears.toMonth, fromMonth)
        )
      )
      .limit(1),

  /* Unpaid arrears a run for a month starting `monthStart` may pay: of revisions in force by
     then, not held by another run. A query on ids only: the caller loads the revisions. */
  payableBy: (tenantId, runId, monthStart, userIds, { dbc }) =>
    userIds.length
      ? dbc
          .select({
            id: salaryArrears.id,
            salaryId: salaryArrears.salaryId,
            userId: salaryArrears.userId,
            fromMonth: salaryArrears.fromMonth,
            toMonth: salaryArrears.toMonth
          })
          .from(salaryArrears)
          .innerJoin(employeeSalaries, eq(employeeSalaries.id, salaryArrears.salaryId))
          .where(
            and(
              scoped(
                salaryArrears,
                tenantId,
                isNull(salaryArrears.paidAt),
                or(isNull(salaryArrears.runId), eq(salaryArrears.runId, runId)),
                inArray(salaryArrears.userId, userIds)
              ),
              eq(employeeSalaries.isActive, true),
              lte(employeeSalaries.effectiveFrom, monthStart)
            )
          )
          .orderBy(asc(salaryArrears.fromMonth))
      : [],

  /* Take arrears for a run. One UPDATE that re-checks the row under its lock, so two runs
     computed at once cannot both take the same arrears. -> claimed or not */
  claim: async (tenantId, arrearsId, runId, amount, { dbc }) => {
    const rows = await dbc
      .update(salaryArrears)
      .set({ runId, amount, updatedAt: new Date() })
      .where(
        scoped(
          salaryArrears,
          tenantId,
          eq(salaryArrears.id, arrearsId),
          isNull(salaryArrears.paidAt),
          or(isNull(salaryArrears.runId), eq(salaryArrears.runId, runId))
        )
      )
      .returning({ id: salaryArrears.id });
    return rows.length > 0;
  },

  /* A draft run lets go of its arrears (recalculation re-takes them; a deleted draft frees them) */
  release: (tenantId, runId, { dbc }) =>
    dbc
      .update(salaryArrears)
      .set({ runId: null, amount: null, updatedAt: new Date() })
      .where(and(eq(salaryArrears.tenantId, tenantId), eq(salaryArrears.runId, runId), isNull(salaryArrears.paidAt))),

  markPaid: (tenantId, runId, { dbc }) =>
    dbc
      .update(salaryArrears)
      .set({ paidAt: new Date(), updatedAt: new Date() })
      .where(and(eq(salaryArrears.tenantId, tenantId), eq(salaryArrears.runId, runId), isNull(salaryArrears.paidAt)))
};

describeDuplicates({
  salary_components_tenant_code_uq: ({ code }) => `A salary component with code ${code} already exists`
});
