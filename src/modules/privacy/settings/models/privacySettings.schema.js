import { boolean, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
    /* A student signs in only once a parent gave the consent STUDENT_LOGIN (AUD-013); off: only
       a refusal or withdrawal stops it */
    studentLoginNeedsConsent: boolean("student_login_needs_consent").notNull().default(false),
    /* The school's grievance officer for personal data (DPDP s. 13, Rule 9), shown in the portal,
       and the days the school commits to answer a request in */
    grievanceOfficerName: text("grievance_officer_name"),
    grievanceOfficerDesignation: text("grievance_officer_designation"),
    grievanceOfficerEmail: text("grievance_officer_email"),
    grievanceOfficerPhone: text("grievance_officer_phone"),
    grievanceResponseDays: integer("grievance_response_days").notNull().default(30),
    updatedBy: uuid("updated_by").references(() => users.id)
  },
  t => [uniqueIndex("privacy_settings_tenant_uq").on(t.tenantId)]
);
