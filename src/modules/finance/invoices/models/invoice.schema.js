import { relations, sql } from "drizzle-orm";
import { check, date, index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns, money } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/index.js";
import { students } from "../../../users/students/models/index.js";
import { academicYears } from "../../../academics/academic-years/models/index.js";
import { feeHeads } from "../../fee-heads/models/feeHead.schema.js";
import { feeStructures } from "../../fee-structures/models/feeStructure.schema.js";
import { installmentPlans, planInstallments } from "../../installment-plans/models/installmentPlan.schema.js";
import { concessions, studentConcessions } from "../../concessions/models/concession.schema.js";
import { INVOICE_KINDS, INVOICE_LINE_TYPES, INVOICE_STATUSES } from "../../shared/constants/finance.constants.js";

export const invoiceStatus = pgEnum("invoice_status", INVOICE_STATUSES);
export const invoiceKind = pgEnum("invoice_kind", INVOICE_KINDS);
export const invoiceLineType = pgEnum("invoice_line_type", INVOICE_LINE_TYPES);

/* A bill for one student. kind STRUCTURE: one fee structure and one installment of the
   student's plan (the structure columns are set only for this kind); AD_HOC, OPENING_BALANCE
   and ARREARS invoices have lines and a due date of their own (AUD-031, AUD-032).
   total = subtotal - discount + late fee, and amount paid never exceeds it (an
   overpayment becomes student credit). balance is computed by the database. */
export const invoices = pgTable(
  "invoices",
  {
    ...baseColumns(),
    invoiceNumber: text("invoice_number").notNull(),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id),
    academicYearId: uuid("academic_year_id")
      .notNull()
      .references(() => academicYears.id),
    kind: invoiceKind("kind").notNull().default("STRUCTURE"),
    feeStructureId: uuid("fee_structure_id").references(() => feeStructures.id),
    installmentPlanId: uuid("installment_plan_id").references(() => installmentPlans.id),
    planInstallmentId: uuid("plan_installment_id").references(() => planInstallments.id),
    /* What made it, for invoices that must not be made twice: an import's row, a charge
       batch (Idempotency-Key), a carry-forward */
    sourceKey: text("source_key"),
    /* CARRIED_FORWARD: the arrears invoice that took over the balance */
    carriedForwardToInvoiceId: uuid("carried_forward_to_invoice_id").references(() => invoices.id),
    issueDate: date("issue_date").notNull(),
    dueDate: date("due_date").notNull(),
    /* Gross of the lines */
    subtotal: money("subtotal").notNull(),
    /* Concessions on the lines */
    discount: money("discount").notNull().default(0),
    lateFee: money("late_fee").notNull().default(0),
    total: money("total").notNull(),
    amountPaid: money("amount_paid").notNull().default(0),
    balance: money("balance").generatedAlwaysAs(sql`total - amount_paid`),
    status: invoiceStatus("status").notNull().default("ISSUED"),
    notes: text("notes"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    /* Late-fee waiver: no late fee is charged once waived; the amount waived is kept */
    lateFeeWaivedAt: timestamp("late_fee_waived_at", { withTimezone: true }),
    lateFeeWaivedBy: uuid("late_fee_waived_by").references(() => users.id),
    lateFeeWaivedAmount: money("late_fee_waived_amount").notNull().default(0),
    lateFeeWaiverReason: text("late_fee_waiver_reason")
  },
  t => [
    uniqueIndex("invoices_tenant_number_uq").on(t.tenantId, t.invoiceNumber),
    /* One live invoice per student, structure and installment */
    uniqueIndex("invoices_student_installment_uq")
      .on(t.studentId, t.feeStructureId, t.planInstallmentId)
      .where(sql`${t.status} <> 'CANCELLED'`),
    index("invoices_student_idx").on(t.studentId, t.academicYearId),
    /* One live invoice per source (an import row, a charge batch line) */
    uniqueIndex("invoices_source_key_uq")
      .on(t.tenantId, t.sourceKey)
      .where(sql`${t.sourceKey} IS NOT NULL AND ${t.status} <> 'CANCELLED'`),
    /* A student's opening balance is brought in once per year */
    uniqueIndex("invoices_opening_balance_uq")
      .on(t.studentId, t.academicYearId)
      .where(sql`${t.kind} = 'OPENING_BALANCE' AND ${t.status} <> 'CANCELLED'`),
    index("invoices_due_idx").on(t.tenantId, t.status, t.dueDate),
    check(
      "invoices_amounts_chk",
      sql`${t.subtotal} >= 0 AND ${t.discount} >= 0 AND ${t.discount} <= ${t.subtotal} AND ${t.lateFee} >= 0 AND ${t.amountPaid} >= 0 AND ${t.lateFeeWaivedAmount} >= 0`
    ),
    check("invoices_total_chk", sql`${t.total} = ${t.subtotal} - ${t.discount} + ${t.lateFee}`),
    check("invoices_paid_chk", sql`${t.amountPaid} <= ${t.total}`),
    check(
      "invoices_structure_chk",
      sql`(${t.kind} = 'STRUCTURE') = (${t.feeStructureId} IS NOT NULL AND ${t.installmentPlanId} IS NOT NULL AND ${t.planInstallmentId} IS NOT NULL)`
    ),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("invoices_academic_year_idx").on(t.academicYearId),
    index("invoices_carried_forward_to_invoice_idx").on(t.carriedForwardToInvoiceId),
    index("invoices_fee_structure_idx").on(t.feeStructureId),
    index("invoices_installment_plan_idx").on(t.installmentPlanId),
    index("invoices_plan_installment_idx").on(t.planInstallmentId)
  ]
);

/* One fee head of an invoice: gross, concessions and net */
export const invoiceLines = pgTable(
  "invoice_lines",
  {
    ...baseColumns(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    feeHeadId: uuid("fee_head_id")
      .notNull()
      .references(() => feeHeads.id),
    description: text("description").notNull(),
    lineType: invoiceLineType("line_type").notNull().default("FEE"),
    /* PREVIOUS_DUES: the invoice whose unpaid balance this line carries */
    carriedFromInvoiceId: uuid("carried_from_invoice_id").references(() => invoices.id),
    amount: money("amount").notNull(),
    discount: money("discount").notNull().default(0),
    netAmount: money("net_amount").notNull()
  },
  t => [
    index("invoice_lines_invoice_idx").on(t.invoiceId),
    index("invoice_lines_carried_from_idx")
      .on(t.carriedFromInvoiceId)
      .where(sql`${t.carriedFromInvoiceId} IS NOT NULL`),
    check(
      "invoice_lines_amounts_chk",
      sql`${t.discount} >= 0 AND ${t.discount} <= ${t.amount} AND ${t.netAmount} = ${t.amount} - ${t.discount}`
    ),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("invoice_lines_fee_head_idx").on(t.feeHeadId)
  ]
);

/* Which concession took how much off a line. The name is copied, so receipts keep
   showing what was applied even if the concession is renamed later. */
export const invoiceLineConcessions = pgTable(
  "invoice_line_concessions",
  {
    ...baseColumns(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    invoiceLineId: uuid("invoice_line_id")
      .notNull()
      .references(() => invoiceLines.id),
    concessionId: uuid("concession_id")
      .notNull()
      .references(() => concessions.id),
    studentConcessionId: uuid("student_concession_id").references(() => studentConcessions.id),
    name: text("name").notNull(),
    amount: money("amount").notNull()
  },
  t => [
    index("invoice_line_concessions_invoice_idx").on(t.invoiceId),
    check("invoice_line_concessions_amount_chk", sql`${t.amount} > 0`),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("invoice_line_concessions_concession_idx").on(t.concessionId),
    index("invoice_line_concessions_invoice_line_idx").on(t.invoiceLineId),
    index("invoice_line_concessions_student_concession_idx").on(t.studentConcessionId)
  ]
);

export const invoicesRelations = relations(invoices, ({ many, one }) => ({
  lines: many(invoiceLines),
  student: one(students, { fields: [invoices.studentId], references: [students.id] }),
  plan: one(installmentPlans, { fields: [invoices.installmentPlanId], references: [installmentPlans.id] }),
  installment: one(planInstallments, { fields: [invoices.planInstallmentId], references: [planInstallments.id] }),
  structure: one(feeStructures, { fields: [invoices.feeStructureId], references: [feeStructures.id] })
}));

export const invoiceLinesRelations = relations(invoiceLines, ({ many, one }) => ({
  invoice: one(invoices, { fields: [invoiceLines.invoiceId], references: [invoices.id] }),
  feeHead: one(feeHeads, { fields: [invoiceLines.feeHeadId], references: [feeHeads.id] }),
  concessions: many(invoiceLineConcessions)
}));

export const invoiceLineConcessionsRelations = relations(invoiceLineConcessions, ({ one }) => ({
  line: one(invoiceLines, { fields: [invoiceLineConcessions.invoiceLineId], references: [invoiceLines.id] }),
  concession: one(concessions, { fields: [invoiceLineConcessions.concessionId], references: [concessions.id] })
}));
