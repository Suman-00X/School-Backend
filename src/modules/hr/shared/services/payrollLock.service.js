import { desc, eq, inArray } from "drizzle-orm";
import { db } from "../../../../common/database/postgres.js";
import { scoped } from "../../../../common/database/repository.js";
import { unprocessable } from "../../../../common/http/errors.js";
import { payrollRuns } from "../../payroll/models/payroll.schema.js";
import { monthLabel, monthOf } from "../utils/period.util.js";

/* A month whose payroll is finalized is closed: its attendance and leave can no
   longer change, so payslips always match the records they were computed from. */
export const payrollLock = {
  /* The latest month whose payroll is finalized ("2026-11"), or null */
  lastFinalizedMonth: async (ctx, { dbc = db } = {}) => {
    const [row] = await dbc
      .select({ month: payrollRuns.month })
      .from(payrollRuns)
      .where(scoped(payrollRuns, ctx.tenantId, eq(payrollRuns.status, "FINALIZED")))
      .orderBy(desc(payrollRuns.month))
      .limit(1);
    return row?.month ?? null;
  },

  /* The first of the dates' months whose payroll is finalized ("2026-11"), or null */
  finalizedMonthOf: async (ctx, dates, { dbc = db } = {}) => {
    const months = [...new Set(dates.map(monthOf))];
    if (!months.length) return null;
    const [closed] = await dbc
      .select({ month: payrollRuns.month })
      .from(payrollRuns)
      .where(scoped(payrollRuns, ctx.tenantId, inArray(payrollRuns.month, months), eq(payrollRuns.status, "FINALIZED")))
      .orderBy(payrollRuns.month)
      .limit(1);
    return closed?.month ?? null;
  },

  assertOpen: async (ctx, dates, { dbc = db } = {}) => {
    const closed = await payrollLock.finalizedMonthOf(ctx, dates, { dbc });
    if (closed) {
      throw unprocessable(
        `Payroll for ${monthLabel(closed)} is finalized; attendance and leave in that month can no longer change`
      );
    }
  }
};
