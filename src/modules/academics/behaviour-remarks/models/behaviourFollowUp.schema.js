import { relations } from "drizzle-orm";
import { boolean, date, index, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/index.js";
import { students } from "../../../users/students/models/index.js";
import { academicYears } from "../../academic-years/models/academicYear.schema.js";
import { FOLLOW_UP_STATUSES } from "../constants/behaviourRemark.constants.js";
import { behaviourRemarks } from "./behaviourRemark.schema.js";

export const behaviourFollowUpStatus = pgEnum("behaviour_follow_up_status", FOLLOW_UP_STATUSES);

/* Something to do about an entry (call the parents, a counselling session, a detention),
   assigned to a member of staff, with a due date and, once done, its outcome. Shared with
   the family, they see the action, the due date and the status, never the outcome. */
export const behaviourFollowUps = pgTable(
  "behaviour_follow_ups",
  {
    ...baseColumns(),
    /* The entry's year (archived years are read-only) */
    academicYearId: uuid("academic_year_id")
      .notNull()
      .references(() => academicYears.id),
    remarkId: uuid("remark_id")
      .notNull()
      .references(() => behaviourRemarks.id),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id),
    /* "Parent call", "Detention"… or the school's own words */
    actionType: text("action_type").notNull(),
    note: text("note"),
    assignedTo: uuid("assigned_to")
      .notNull()
      .references(() => users.id),
    dueDate: date("due_date"),
    status: behaviourFollowUpStatus("status").notNull().default("OPEN"),
    /* How it went: staff only */
    outcome: text("outcome"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: uuid("completed_by").references(() => users.id),
    sharedWithFamily: boolean("shared_with_family").notNull().default(false),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id)
  },
  t => [
    index("behaviour_follow_ups_remark_idx").on(t.tenantId, t.remarkId),
    index("behaviour_follow_ups_assignee_idx").on(t.tenantId, t.assignedTo, t.status),
    index("behaviour_follow_ups_student_idx").on(t.tenantId, t.studentId),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("behaviour_follow_ups_academic_year_idx").on(t.academicYearId)
  ]
);

/* Staff-only notes on an entry: a thread the student and the parents never see */
export const behaviourNotes = pgTable(
  "behaviour_notes",
  {
    ...baseColumns(),
    academicYearId: uuid("academic_year_id")
      .notNull()
      .references(() => academicYears.id),
    remarkId: uuid("remark_id")
      .notNull()
      .references(() => behaviourRemarks.id),
    body: text("body").notNull(),
    writtenBy: uuid("written_by")
      .notNull()
      .references(() => users.id)
  },
  t => [
    index("behaviour_notes_remark_idx").on(t.tenantId, t.remarkId, t.createdAt),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("behaviour_notes_academic_year_idx").on(t.academicYearId)
  ]
);

export const behaviourFollowUpsRelations = relations(behaviourFollowUps, ({ one }) => ({
  remark: one(behaviourRemarks, { fields: [behaviourFollowUps.remarkId], references: [behaviourRemarks.id] }),
  student: one(students, { fields: [behaviourFollowUps.studentId], references: [students.id] }),
  assignee: one(users, {
    fields: [behaviourFollowUps.assignedTo],
    references: [users.id],
    relationName: "behaviourFollowUpAssignee"
  }),
  completer: one(users, {
    fields: [behaviourFollowUps.completedBy],
    references: [users.id],
    relationName: "behaviourFollowUpCompleter"
  }),
  creator: one(users, {
    fields: [behaviourFollowUps.createdBy],
    references: [users.id],
    relationName: "behaviourFollowUpCreator"
  })
}));

export const behaviourNotesRelations = relations(behaviourNotes, ({ one }) => ({
  writer: one(users, {
    fields: [behaviourNotes.writtenBy],
    references: [users.id],
    relationName: "behaviourNoteWriter"
  })
}));
