/* What a family (a parent or the student) sees of a payment or a refund (AR-CQF-1): the
   amounts, dates, status, receipt number and method, with a plain explanation of a status
   that needs one. Staff-side fields stay out (data minimisation): who received or voided a
   payment, notes, review/back-date/void reasons, gateway ids, a refund's reason, its gateway
   error and who asked for or approved it. An allowlist, so a column added later is not sent
   to families by default. */

const PAYMENT_NOTES = {
  PENDING: "Waiting for the payment gateway to confirm this payment.",
  FAILED: "This payment did not go through.",
  VOIDED: "Cancelled by the school. This receipt is no longer valid.",
  EXPIRED: "This online payment was not completed."
};
/* A gateway answer that did not match its order: finance staff check it */
const IN_REVIEW = "The school is checking this payment with the payment gateway.";

const REFUND_NOTES = {
  PENDING: "Being processed. It can take a few working days to reach you.",
  FAILED: "The refund could not be completed. The school will contact you."
};

export const paymentFamilyView = {
  payment: p =>
    p && {
      id: p.id,
      createdAt: p.createdAt,
      invoiceId: p.invoiceId,
      studentId: p.studentId,
      amount: p.amount,
      excessAmount: p.excessAmount,
      refundedAmount: p.refundedAmount,
      balanceAfter: p.balanceAfter,
      method: p.method,
      status: p.status,
      receiptNumber: p.receiptNumber,
      paidAt: p.paidAt,
      /* The family's own cheque number or UPI/bank reference */
      reference: p.reference,
      statusNote: p.status === "PENDING" && p.reviewReason ? IN_REVIEW : (PAYMENT_NOTES[p.status] ?? null)
    },

  /* An online payment the family just made, with where its invoice now stands */
  paymentWithInvoice: p =>
    p && {
      ...paymentFamilyView.payment(p),
      invoice: p.invoice && {
        id: p.invoice.id,
        invoiceNumber: p.invoice.invoiceNumber,
        total: p.invoice.total,
        amountPaid: p.invoice.amountPaid,
        balance: p.invoice.balance,
        status: p.invoice.status
      }
    },

  refund: r =>
    r && {
      id: r.id,
      createdAt: r.createdAt,
      paymentId: r.paymentId,
      invoiceId: r.invoiceId,
      studentId: r.studentId,
      refundNumber: r.refundNumber,
      amount: r.amount,
      fromInvoice: r.fromInvoice,
      fromCredit: r.fromCredit,
      method: r.method,
      status: r.status,
      /* How it was paid back: cheque number or bank reference */
      reference: r.reference,
      processedAt: r.processedAt,
      failedAt: r.failedAt,
      statusNote: REFUND_NOTES[r.status] ?? null
    }
};
