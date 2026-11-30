import { sql } from "drizzle-orm";
import { check, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { activeRows, baseColumns } from "../../../../common/database/columns.js";
import { userRole, users } from "../../../users/accounts/models/user.schema.js";

/* A school's changes to one built-in role (AR-C2A-4): permission keys taken from the role and
   keys added to it from the allowlist. One row per role; no row = the built-in defaults.
   Which keys may be listed is decided by the service (and re-checked when applied). */
export const rolePolicies = pgTable(
  "role_policies",
  {
    ...baseColumns(),
    role: userRole("role").notNull(),
    removed: text("removed")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    added: text("added")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    updatedBy: uuid("updated_by").references(() => users.id)
  },
  t => [
    uniqueIndex("role_policies_tenant_role_uq").on(t.tenantId, t.role).where(activeRows(t)),
    check("role_policies_size_chk", sql`cardinality(${t.removed}) + cardinality(${t.added}) <= 500`)
  ]
);
