import { boolean, jsonb, pgTable, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/user.schema.js";

/* A school's privacy settings, one row (created on first change; defaults until then).
   retention: { <data class>: days } for the classes the school changed (privacy.constants). */
export const privacySettings = pgTable(
  "privacy_settings",
  {
    ...baseColumns(),
    retention: jsonb("retention")
      .notNull()
      .default(sql`'{}'::jsonb`),
    /* Government exports leave out students without the matching consent (GOV_UDISE, GOV_APAAR) */
    governmentExportRequiresConsent: boolean("government_export_requires_consent").notNull().default(false),
    /* An admission needs the core-processing consent recorded as given */
    requireAdmissionConsent: boolean("require_admission_consent").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => users.id)
  },
  t => [uniqueIndex("privacy_settings_tenant_uq").on(t.tenantId)]
);
