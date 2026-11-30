import { count, eq, inArray } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { behaviourFollowUps as f, behaviourNotes } from "../models/behaviourFollowUp.schema.js";

export const behaviourFollowUpRepository = {
  ...createRepository({ table: f, queryKey: "behaviourFollowUps" }),

  /* Open follow-ups per remark, for the log's badges */
  openPerRemark: async (tenantId, remarkIds) => {
    if (!remarkIds.length) return new Map();
    const rows = await db
      .select({ remarkId: f.remarkId, count: count() })
      .from(f)
      .where(scoped(f, tenantId, inArray(f.remarkId, remarkIds), eq(f.status, "OPEN")))
      .groupBy(f.remarkId);
    return new Map(rows.map(row => [row.remarkId, row.count]));
  }
};

export const behaviourNoteRepository = createRepository({ table: behaviourNotes, queryKey: "behaviourNotes" });
