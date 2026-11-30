import { relations, sql } from "drizzle-orm";
import { date, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../accounts/models/user.schema.js";

export const students = pgTable(
  "students",
  {
    ...baseColumns(),
    userId: uuid("user_id")
      .notNull()
      .unique()
      .references(() => users.id),
    studentCode: text("student_code").notNull(),
    admissionNumber: text("admission_number").notNull(),
    admissionDate: date("admission_date"),
    bloodGroup: text("blood_group"),
    category: text("category"),
    religion: text("religion"),
    /* National ids (NEP 2020): the UDISE+ Permanent Education Number (11 digits) and the
       APAAR id ("One Nation One Student ID", 12 digits), with the date the parents consented.
       PEN, APAAR id, category and religion are encrypted (users/shared/utils/sensitiveFields);
       the digests keep PEN and APAAR id unique without being readable. */
    pen: text("pen"),
    penDigest: text("pen_digest"),
    apaarId: text("apaar_id"),
    apaarIdDigest: text("apaar_id_digest"),
    apaarConsentOn: date("apaar_consent_on"),
    motherTongue: text("mother_tongue"),
    description: text("description"),
    /* When the retention purge cleared the optional data of a student who left (privacy) */
    optionalDataPurgedAt: timestamp("optional_data_purged_at", { withTimezone: true })
  },
  t => [
    uniqueIndex("students_tenant_admission_number_uq").on(t.tenantId, t.admissionNumber),
    uniqueIndex("students_tenant_student_code_uq").on(t.tenantId, t.studentCode),
    uniqueIndex("students_tenant_pen_digest_uq")
      .on(t.tenantId, t.penDigest)
      .where(sql`${t.penDigest} IS NOT NULL`),
    uniqueIndex("students_tenant_apaar_id_digest_uq")
      .on(t.tenantId, t.apaarIdDigest)
      .where(sql`${t.apaarIdDigest} IS NOT NULL`)
  ]
);

export const studentsRelations = relations(students, ({ one }) => ({
  user: one(users, { fields: [students.userId], references: [users.id] })
}));
