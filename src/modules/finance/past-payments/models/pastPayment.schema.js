import { relations, sql } from "drizzle-orm";
import { check, date, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { students } from "../../../users/students/models/student.schema.js";
import { money } from "../../shared/models/money.columns.js";

/* What a family paid before the school moved in (AUD-031), brought from the old system for
   reference only: shown on the student's fee account and statement, never posted to the books
   (what is still owed comes in as an opening balance) and never changed. entry_key: the row's
   identity (student, date, amount, old receipt), so importing a file twice adds nothing. */
export const pastPayments = pgTable(
  "past_payments",
  {
    ...baseColumns(),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id),
    paidOn: date("paid_on").notNull(),
    amount: money("amount").notNull(),
    /* As the old system printed them */
    receiptNumber: text("receipt_number"),
    method: text("method"),
    description: text("description"),
    entryKey: text("entry_key").notNull()
  },
  t => [
    uniqueIndex("past_payments_entry_uq").on(t.tenantId, t.entryKey),
    index("past_payments_student_idx").on(t.studentId, t.paidOn),
    check("past_payments_amount_chk", sql`${t.amount} > 0`)
  ]
);

export const pastPaymentsRelations = relations(pastPayments, ({ one }) => ({
  student: one(students, { fields: [pastPayments.studentId], references: [students.id] })
}));
