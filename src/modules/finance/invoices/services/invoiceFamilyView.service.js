import { paymentFamilyView } from "../../payments/services/paymentFamilyView.service.js";

/* What a family (a parent or the student) sees of an invoice, a fee statement and the credit
   ledger (AR-CQF-1). Staff-side fields stay out (data minimisation): who waived a late fee,
   the staff notes and author of a credit entry, internal plan/structure ids and the staff
   fields of payments and refunds (paymentFamilyView). An allowlist, so a column added later
   is not sent to families by default. */

const line = l => ({
  id: l.id,
  description: l.description,
  lineType: l.lineType,
  carriedFromInvoiceId: l.carriedFromInvoiceId,
  amount: l.amount,
  discount: l.discount,
  netAmount: l.netAmount,
  feeHead: l.feeHead && { id: l.feeHead.id, name: l.feeHead.name, code: l.feeHead.code },
  concessions: l.concessions ?? []
});

const creditEntry = c =>
  c && {
    id: c.id,
    createdAt: c.createdAt,
    entryType: c.entryType,
    amount: c.amount,
    paymentId: c.paymentId,
    invoiceId: c.invoiceId,
    method: c.method,
    reference: c.reference,
    ...(c.invoice !== undefined && {
      invoice: c.invoice && { id: c.invoice.id, invoiceNumber: c.invoice.invoiceNumber }
    })
  };

const invoice = i =>
  i && {
    id: i.id,
    createdAt: i.createdAt,
    invoiceNumber: i.invoiceNumber,
    studentId: i.studentId,
    academicYearId: i.academicYearId,
    kind: i.kind,
    carriedForwardToInvoiceId: i.carriedForwardToInvoiceId,
    issueDate: i.issueDate,
    dueDate: i.dueDate,
    subtotal: i.subtotal,
    discount: i.discount,
    lateFee: i.lateFee,
    total: i.total,
    amountPaid: i.amountPaid,
    balance: i.balance,
    status: i.status,
    /* Printed on the invoice */
    notes: i.notes,
    cancelledAt: i.cancelledAt,
    cancelReason: i.cancelReason,
    lines: (i.lines ?? []).map(line),
    installment: i.installment ?? null,
    plan: i.plan ?? null,
    structure: i.structure ?? null,
    student: i.student,
    isOverdue: i.isOverdue,
    concessions: i.concessions ?? [],
    lateFeeWaiver: i.lateFeeWaiver
      ? { amount: i.lateFeeWaiver.amount, reason: i.lateFeeWaiver.reason, waivedAt: i.lateFeeWaiver.waivedAt }
      : null
  };

export const invoiceFamilyView = {
  invoice,
  creditEntry,

  /* An invoice with its payments and the credit used on it */
  detail: i =>
    i && {
      ...invoice(i),
      payments: (i.payments ?? []).map(paymentFamilyView.payment),
      creditApplications: (i.creditApplications ?? []).map(creditEntry)
    },

  statement: s => ({
    studentId: s.studentId,
    academicYearId: s.academicYearId,
    currency: s.currency,
    installmentPlan: s.installmentPlan,
    concessions: s.concessions,
    totals: s.totals,
    credit: s.credit,
    invoices: s.invoices.map(invoice),
    payments: s.payments.map(paymentFamilyView.payment),
    refunds: s.refunds.map(paymentFamilyView.refund),
    creditEntries: s.creditEntries.map(creditEntry),
    pastPayments: s.pastPayments
  })
};
