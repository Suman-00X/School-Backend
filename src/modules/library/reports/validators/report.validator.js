import { z } from "../../../../common/validation/zod.js";
import { date, paginationQuery } from "../../../../common/validation/schemas.js";
import { BORROWER_ROLES } from "../../shared/constants/library.constants.js";

/* Omit for JSON; csv or xlsx downloads a file */
const format = z.enum(["csv", "xlsx"]).optional();

const period = z
  .object({ format, from: date(), to: date() })
  .refine(q => q.to >= q.from, { path: ["to"], message: "must be on or after from" });

/* Reports whose list grows with the school: JSON a page at a time (default 50, at most 100) */
const paged = (shape = {}) =>
  paginationQuery.extend({ limit: z.coerce.number().int().min(1).max(100).default(50), format, ...shape });

export const reportValidators = {
  currentLoans: { query: paged() },
  overdue: { query: paged() },
  finesCollected: { query: period },
  finesOutstanding: { query: paged() },
  mostBorrowed: {
    query: z
      .object({ format, from: date(), to: date(), limit: z.coerce.number().int().min(1).max(100).default(20) })
      .refine(q => q.to >= q.from, { path: ["to"], message: "must be on or after from" })
  },
  inactiveBorrowers: { query: paged({ since: date(), role: z.enum(BORROWER_ROLES).optional() }) },
  acquisitions: { query: period }
};
