import { relations, sql } from "drizzle-orm";
import { boolean, check, date, index, integer, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/index.js";
import { students } from "../../../users/students/models/index.js";
import { academicYears } from "../../academic-years/models/academicYear.schema.js";
import { sections } from "../../sections/models/section.schema.js";
import { MAX_POINTS, REMARK_KINDS, REMARK_SEVERITIES } from "../constants/behaviourRemark.constants.js";
import { behaviourCategories } from "./behaviourCategory.schema.js";

export const behaviourRemarkKind = pgEnum("behaviour_remark_kind", REMARK_KINDS);
export const behaviourRemarkSeverity = pgEnum("behaviour_remark_severity", REMARK_SEVERITIES);

const MAX = sql.raw(String(MAX_POINTS));

/* One entry in a student's behaviour log book: written by a teacher (or the office),
   read by the student's teachers, the student and their parents. A parent acknowledges
   it, like signing the school diary; editing the entry asks for that again. A staff-only
   entry is never shown to the family (D-88). */
export const behaviourRemarks = pgTable(
  "behaviour_remarks",
  {
    ...baseColumns(),
    /* The year it happened in (archived years are read-only) */
    academicYearId: uuid("academic_year_id")
      .notNull()
      .references(() => academicYears.id),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id),
    /* The student's section when it was recorded: decides which teachers see it */
    sectionId: uuid("section_id")
      .notNull()
      .references(() => sections.id),
    occurredOn: date("occurred_on").notNull(),
    kind: behaviourRemarkKind("kind").notNull(),
    /* Concerns and incidents only */
    severity: behaviourRemarkSeverity("severity"),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => behaviourCategories.id),
    /* Merit points: earned (appreciation), lost (concern, incident), none (note) */
    points: integer("points").notNull().default(0),
    /* Hidden from the student and the parents: no notice, no acknowledgement */
    staffOnly: boolean("staff_only").notNull().default(false),
    remark: text("remark").notNull(),
    /* What was done about it: parents called, detention, a word with the counsellor… */
    actionTaken: text("action_taken"),
    recordedBy: uuid("recorded_by")
      .notNull()
      .references(() => users.id),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: uuid("acknowledged_by").references(() => users.id)
  },
  t => [
    index("behaviour_remarks_student_idx").on(t.tenantId, t.studentId, t.occurredOn),
    index("behaviour_remarks_section_idx").on(t.tenantId, t.sectionId, t.occurredOn),
    index("behaviour_remarks_category_idx").on(t.tenantId, t.categoryId),
    check("behaviour_remarks_severity_chk", sql`(${t.kind} IN ('CONCERN', 'INCIDENT')) = (${t.severity} IS NOT NULL)`),
    check(
      "behaviour_remarks_points_chk",
      sql`CASE ${t.kind} WHEN 'APPRECIATION' THEN ${t.points} BETWEEN 0 AND ${MAX} WHEN 'NOTE' THEN ${t.points} = 0 ELSE ${t.points} BETWEEN -${MAX} AND 0 END`
    ),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("behaviour_remarks_academic_year_idx").on(t.academicYearId),
    index("behaviour_remarks_recorded_by_idx").on(t.recordedBy)
  ]
);

export const behaviourRemarksRelations = relations(behaviourRemarks, ({ one }) => ({
  student: one(students, { fields: [behaviourRemarks.studentId], references: [students.id] }),
  category: one(behaviourCategories, { fields: [behaviourRemarks.categoryId], references: [behaviourCategories.id] }),
  recorder: one(users, {
    fields: [behaviourRemarks.recordedBy],
    references: [users.id],
    relationName: "behaviourRecorder"
  }),
  acknowledger: one(users, {
    fields: [behaviourRemarks.acknowledgedBy],
    references: [users.id],
    relationName: "behaviourAcknowledger"
  })
}));
