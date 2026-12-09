import { relations } from "drizzle-orm";
import { boolean, index, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { students } from "../../../users/students/models/index.js";
import { academicYears } from "../../academic-years/models/academicYear.schema.js";
import { sections } from "../../sections/models/section.schema.js";
import { ADMISSION_TYPES, ENROLLMENT_STATUSES } from "../../shared/constants/academic.constants.js";

export const admissionType = pgEnum("admission_type", ADMISSION_TYPES);
export const enrollmentStatus = pgEnum("enrollment_status", ENROLLMENT_STATUSES);

/* A student's section and roll number for one academic year.
   Promotion adds the next year's row and marks this one LEFT. */
export const studentEnrollments = pgTable(
  "student_enrollments",
  {
    ...baseColumns(),
    academicYearId: uuid("academic_year_id")
      .notNull()
      .references(() => academicYears.id),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id),
    sectionId: uuid("section_id")
      .notNull()
      .references(() => sections.id),
    rollNumber: text("roll_number").notNull(),
    admissionType: admissionType("admission_type"),
    status: enrollmentStatus("status").notNull().default("ACTIVE"),
    description: text("description"),
    /* Placed in a full section by an administrator (AUD-053): why, who and when */
    capacityOverrideReason: text("capacity_override_reason"),
    capacityOverriddenBy: uuid("capacity_overridden_by"),
    capacityOverriddenAt: timestamp("capacity_overridden_at", { withTimezone: true })
  },
  t => [
    /* One enrollment per student per year */
    uniqueIndex("student_enrollments_year_student_uq").on(t.academicYearId, t.studentId),
    uniqueIndex("student_enrollments_section_roll_uq").on(t.sectionId, t.rollNumber),
    index("student_enrollments_student_idx").on(t.studentId)
  ]
);

export const studentEnrollmentsRelations = relations(studentEnrollments, ({ one }) => ({
  student: one(students, { fields: [studentEnrollments.studentId], references: [students.id] }),
  section: one(sections, { fields: [studentEnrollments.sectionId], references: [sections.id] })
}));

/* AUD-061: one promotion (a section, or one student), kept so it can be undone as a whole.
   items: [{ studentId, action: PROMOTE | REPEAT | LEAVE, sourceEnrollmentId, targetEnrollmentId }]
   deferred: promoted before the source year ended, so the source enrollments stay ACTIVE
   (registers, marks) until the target year becomes current; sourcesClosedAt says when they
   were closed (at once when not deferred). */
export const promotionBatches = pgTable(
  "promotion_batches",
  {
    ...baseColumns(),
    fromAcademicYearId: uuid("from_academic_year_id")
      .notNull()
      .references(() => academicYears.id),
    toAcademicYearId: uuid("to_academic_year_id")
      .notNull()
      .references(() => academicYears.id),
    /* null: a single student's promotion */
    fromSectionId: uuid("from_section_id").references(() => sections.id),
    toSectionId: uuid("to_section_id")
      .notNull()
      .references(() => sections.id),
    items: jsonb("items").notNull(),
    deferred: boolean("deferred").notNull().default(false),
    sourcesClosedAt: timestamp("sources_closed_at", { withTimezone: true }),
    createdBy: uuid("created_by"),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    undoneBy: uuid("undone_by")
  },
  t => [
    index("promotion_batches_to_year_idx").on(t.toAcademicYearId),
    index("promotion_batches_from_section_idx").on(t.fromSectionId),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("promotion_batches_from_academic_year_idx").on(t.fromAcademicYearId),
    index("promotion_batches_to_section_idx").on(t.toSectionId)
  ]
);
