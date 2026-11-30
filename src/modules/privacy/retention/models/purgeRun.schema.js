import { index, integer, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/user.schema.js";
import { PURGE_TRIGGERS } from "../../shared/constants/privacy.constants.js";

export const purgeTrigger = pgEnum("purge_trigger", PURGE_TRIGGERS);

/* One data class purged once: what was older than `cutoff` and how many records went.
   Never names a person: counts only. */
export const retentionPurgeRuns = pgTable(
  "retention_purge_runs",
  {
    ...baseColumns(),
    dataClass: text("data_class").notNull(),
    days: integer("days").notNull(),
    cutoff: timestamp("cutoff", { withTimezone: true }).notNull(),
    removed: integer("removed").notNull().default(0),
    durationMs: integer("duration_ms").notNull().default(0),
    /* Why the purge of this class failed (the others still ran) */
    error: text("error"),
    trigger: purgeTrigger("trigger").notNull(),
    triggeredBy: uuid("triggered_by").references(() => users.id)
  },
  t => [index("retention_purge_runs_tenant_created_idx").on(t.tenantId, t.createdAt)]
);
