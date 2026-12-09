import { relations, sql } from "drizzle-orm";
import { check, index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns, money } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/index.js";
import { students } from "../../../users/students/models/index.js";
import { invoices } from "../../invoices/models/invoice.schema.js";
import { PAYMENT_METHODS, PAYMENT_STATUSES } from "../../shared/constants/finance.constants.js";

export const paymentMethod = pgEnum("payment_method", PAYMENT_METHODS);
export const paymentStatus = pgEnum("payment_status", PAYMENT_STATUSES);

/* Money received against an invoice. Online payments start PENDING with a
   gateway order and become SUCCEEDED when the gateway confirms them. A counter payment
   recorded by mistake can be VOIDED (reversed, receipt kept and marked VOID).
   amount is what was received; excess_amount of it was more than the invoice's
   balance at that moment and went to the student's credit (D-21). */
export const payments = pgTable(
  "payments",
  {
    ...baseColumns(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id),
    amount: money("amount").notNull(),
    excessAmount: money("excess_amount").notNull().default(0),
    /* Paid back so far (refunds that have not failed) */
    refundedAmount: money("refunded_amount").notNull().default(0),
    /* The invoice's balance right after this payment (printed on the receipt) */
    balanceAfter: money("balance_after"),
    method: paymentMethod("method").notNull(),
    status: paymentStatus("status").notNull().default("PENDING"),
    receiptNumber: text("receipt_number"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    /* Cheque number, UPI/bank reference… */
    reference: text("reference"),
    gatewayProvider: text("gateway_provider"),
    gatewayOrderId: text("gateway_order_id"),
    gatewayPaymentId: text("gateway_payment_id"),
    receivedBy: uuid("received_by").references(() => users.id),
    notes: text("notes"),
    /* An online payment the gateway reported differently from its order (amount, currency):
       not settled, listed for finance staff (needsReview) */
    reviewReason: text("review_reason"),
    /* Why an administrator dated a counter payment before the school's back-dating window */
    backdateReason: text("backdate_reason"),
    /* A void: who, when and why (status VOIDED) */
    voidedBy: uuid("voided_by").references(() => users.id),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidReason: text("void_reason")
  },
  t => [
    uniqueIndex("payments_tenant_receipt_uq").on(t.tenantId, t.receiptNumber),
    uniqueIndex("payments_gateway_order_uq").on(t.tenantId, t.gatewayProvider, t.gatewayOrderId),
    uniqueIndex("payments_gateway_payment_uq").on(t.tenantId, t.gatewayProvider, t.gatewayPaymentId),
    index("payments_invoice_idx").on(t.invoiceId),
    index("payments_paid_at_idx").on(t.tenantId, t.status, t.paidAt),
    /* The fee-collections export's date: when the money was recorded (AUD-086,
       reports/exports RECORDED_AT; the expression must stay the same) */
    index("payments_recorded_at_idx")
      .on(t.tenantId, sql`(CASE WHEN ${t.method} = 'ONLINE' THEN ${t.paidAt} ELSE ${t.createdAt} END)`)
      .where(sql`${t.status} = 'SUCCEEDED' AND ${t.isActive}`),
    check("payments_amount_chk", sql`${t.amount} > 0 AND ${t.excessAmount} >= 0 AND ${t.excessAmount} <= ${t.amount}`),
    check("payments_refunded_chk", sql`${t.refundedAmount} >= 0 AND ${t.refundedAmount} <= ${t.amount}`),
    /* Status compared as text: a new enum value cannot be used in the migration that adds it */
    check(
      "payments_void_chk",
      sql`(${t.status}::text = 'VOIDED') = (${t.voidedAt} IS NOT NULL) AND (${t.voidedAt} IS NULL OR (${t.voidedBy} IS NOT NULL AND ${t.voidReason} IS NOT NULL))`
    ),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("payments_student_idx").on(t.studentId),
    index("payments_received_by_idx").on(t.receivedBy)
  ]
);

export const paymentsRelations = relations(payments, ({ one }) => ({
  invoice: one(invoices, { fields: [payments.invoiceId], references: [invoices.id] }),
  student: one(students, { fields: [payments.studentId], references: [students.id] })
}));
