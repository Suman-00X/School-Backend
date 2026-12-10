import { desc, eq, gte, or, sql } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { transportAssignments as assignments } from "../models/assignment.schema.js";

export const assignmentRepository = {
  ...createRepository({ table: assignments, queryKey: "transportAssignments", orderBy: desc(assignments.createdAt) }),

  /* Lock one assignment (end / change) */
  lockForUpdate: async (tenantId, assignmentId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(assignments)
      .where(scoped(assignments, tenantId, eq(assignments.id, assignmentId)))
      .for("update");
    return row ?? null;
  },

  /* Students on assignments not over by `today` (open, or ending today or later), grouped
     by a column -> Map(value -> count). A student counts once per value: a stop change
     from a later day leaves them two seats on the route until then. */
  countRidersBy: async (tenantId, column, today, conditions = [], { dbc = db } = {}) => {
    const riding = or(eq(assignments.status, "ACTIVE"), gte(assignments.endDate, today));
    const rows = await dbc
      .select({ key: column, count: sql`count(DISTINCT ${assignments.studentId})::int` })
      .from(assignments)
      .where(scoped(assignments, tenantId, riding, ...conditions))
      .groupBy(column);
    return new Map(rows.map(row => [row.key, row.count]));
  }
};
