import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import {
  INVOICE_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  REFUND_METHODS,
  REFUND_SOURCES,
  REFUND_STATUSES
} from "../../shared/constants/finance.constants.js";
import { FinanceActorBrief, FinanceStudentBrief } from "../../shared/validators/finance.responses.js";

/* What /api/v1/finance/payments, /finance/refunds and the payment routes under
   /finance/invoices and /finance/students answer (AUD-174). Receipts are PDFs (no schema). */

const paymentFields = {
  invoiceId: wire.id(),
  studentId: wire.id(),
  /* What was received */
  amount: wire.money(),
  /* The part beyond the invoice's balance, kept as the student's credit */
  excessAmount: wire.money(),
  /* Paid back so far (refunds that have not failed) */
  refundedAmount: wire.money(),
  /* The invoice's balance right after this payment (null: an online order not paid yet) */
  balanceAfter: wire.money().nullable(),
  method: z.enum(PAYMENT_METHODS),
  status: z.enum(PAYMENT_STATUSES),
  /* null until the payment succeeds */
  receiptNumber: z.string().nullable(),
  paidAt: wire.dateTime().nullable(),
  /* Cheque number, UPI or bank reference */
  reference: z.string().nullable(),
  gatewayProvider: z.string().nullable(),
  gatewayOrderId: z.string().nullable(),
  gatewayPaymentId: z.string().nullable(),
  /* Who recorded it at the counter (or started the online payment) */
  receivedBy: wire.id().nullable(),
  notes: z.string().nullable(),
  /* The gateway reported it differently from its order: not settled, for finance staff to check */
  reviewReason: z.string().nullable(),
  /* Why an administrator dated it before the back-dating window */
  backdateReason: z.string().nullable(),
  /* A void (status VOIDED): who, when and why */
  voidedBy: wire.id().nullable(),
  voidedAt: wire.dateTime().nullable(),
  voidReason: z.string().nullable()
};

/* A payment as an invoice or a statement lists it */
export const PaymentRecord = named(
  "PaymentRecord",
  record({
    ...paymentFields,
    receivedByName: z.string().nullable().optional().describe("Absent on statements"),
    voidedByName: z.string().nullable().optional().describe("Absent on statements")
  })
);

/* GET /finance/payments rows and the answer of every payment write */
export const Payment = named(
  "Payment",
  record({
    ...paymentFields,
    receivedByName: z.string().nullable(),
    voidedByName: z.string().nullable(),
    invoice: z.object({
      id: wire.id(),
      invoiceNumber: z.string(),
      subtotal: wire.money(),
      discount: wire.money(),
      lateFee: wire.money(),
      total: wire.money(),
      amountPaid: wire.money(),
      balance: wire.money(),
      status: z.enum(INVOICE_STATUSES)
    }),
    student: FinanceStudentBrief
  })
);

/* What the payer's app needs to open the gateway's checkout */
export const PaymentOrder = named(
  "PaymentOrder",
  z.object({
    paymentId: wire.id(),
    provider: z.string(),
    orderId: z.string(),
    /* The school's public gateway key */
    keyId: z.string(),
    amount: wire.money(),
    /* The amount in paise/cents, as the checkout takes it */
    amountMinor: z.number().int(),
    currency: z.string(),
    invoiceNumber: z.string(),
    invoiceBalance: wire.money()
  })
);

const refundFields = {
  /* Both null for a refund of the student's credit */
  paymentId: wire.id().nullable(),
  invoiceId: wire.id().nullable(),
  studentId: wire.id(),
  /* Given when executed: null while requested or submitting, and for rejected requests */
  refundNumber: z.string().nullable(),
  amount: wire.money(),
  fromInvoice: wire.money(),
  fromCredit: wire.money(),
  /* A gateway refund the books could not cover (to review) */
  unallocated: wire.money(),
  method: z.enum(REFUND_METHODS),
  status: z.enum(REFUND_STATUSES),
  source: z.enum(REFUND_SOURCES),
  reason: z.string().nullable(),
  reference: z.string().nullable(),
  gatewayProvider: z.string().nullable(),
  gatewayRefundId: z.string().nullable(),
  /* The gateway's last refusal (the request waits for approval again) */
  gatewayError: z.string().nullable(),
  requestedBy: wire.id().nullable(),
  approvedBy: wire.id().nullable(),
  approvedAt: wire.dateTime().nullable(),
  /* Approved by the school's approval limit, not by a second person */
  autoApproved: z.boolean(),
  rejectedBy: wire.id().nullable(),
  rejectedAt: wire.dateTime().nullable(),
  rejectionReason: z.string().nullable(),
  processedAt: wire.dateTime().nullable(),
  failedAt: wire.dateTime().nullable()
};

/* A refund as a statement lists it */
export const PaymentRefundRecord = named("PaymentRefundRecord", record(refundFields));

/* GET /finance/refunds rows and the answer of every refund write */
export const PaymentRefund = named(
  "PaymentRefund",
  record({
    ...refundFields,
    payment: z
      .object({
        id: wire.id(),
        receiptNumber: z.string().nullable(),
        method: z.enum(PAYMENT_METHODS),
        amount: wire.money(),
        refundedAmount: wire.money(),
        paidAt: wire.dateTime().nullable(),
        reference: z.string().nullable()
      })
      .nullable(),
    invoice: z
      .object({
        id: wire.id(),
        invoiceNumber: z.string(),
        total: wire.money(),
        amountPaid: wire.money(),
        balance: wire.money(),
        status: z.enum(INVOICE_STATUSES)
      })
      .nullable(),
    student: FinanceStudentBrief,
    requester: FinanceActorBrief.nullable(),
    approver: FinanceActorBrief.nullable(),
    rejecter: FinanceActorBrief.nullable()
  })
);

/* What a family sees of a payment (portal; AR-CQF-1): no staff identities, notes, reasons or
   gateway ids */
export const FamilyPayment = named(
  "FamilyPayment",
  z.object({
    id: wire.id(),
    createdAt: wire.dateTime(),
    invoiceId: wire.id(),
    studentId: wire.id(),
    amount: wire.money(),
    excessAmount: wire.money(),
    refundedAmount: wire.money(),
    balanceAfter: wire.money().nullable(),
    method: z.enum(PAYMENT_METHODS),
    status: z.enum(PAYMENT_STATUSES),
    receiptNumber: z.string().nullable(),
    paidAt: wire.dateTime().nullable(),
    /* The family's cheque number or UPI/bank reference */
    reference: z.string().nullable(),
    /* A plain explanation of a status that needs one (null when paid) */
    statusNote: z.string().nullable()
  })
);

/* POST /me/payments/confirmations: the family's payment and where its invoice now stands */
export const FamilyPaymentConfirmation = named(
  "FamilyPaymentConfirmation",
  FamilyPayment.extend({
    invoice: z.object({
      id: wire.id(),
      invoiceNumber: z.string(),
      total: wire.money(),
      amountPaid: wire.money(),
      balance: wire.money(),
      status: z.enum(INVOICE_STATUSES)
    })
  })
);

/* What a family sees of a refund (portal; AR-CQF-1): no reason, gateway error or staff ids */
export const FamilyRefund = named(
  "FamilyRefund",
  z.object({
    id: wire.id(),
    createdAt: wire.dateTime(),
    paymentId: wire.id().nullable(),
    invoiceId: wire.id().nullable(),
    studentId: wire.id(),
    refundNumber: z.string().nullable(),
    amount: wire.money(),
    fromInvoice: wire.money(),
    fromCredit: wire.money(),
    method: z.enum(REFUND_METHODS),
    status: z.enum(REFUND_STATUSES),
    /* How it was paid back: cheque number or bank reference */
    reference: z.string().nullable(),
    processedAt: wire.dateTime().nullable(),
    failedAt: wire.dateTime().nullable(),
    /* e.g. FAILED: "The refund could not be completed. The school will contact you." */
    statusNote: z.string().nullable()
  })
);

export const paymentResponses = {
  one: Payment,
  many: z.array(Payment),
  order: PaymentOrder,
  refund: PaymentRefund,
  refunds: z.array(PaymentRefund),
  /* The gateway's webhook: handled, or kept for finance staff to review */
  webhook: z.object({ handled: z.boolean(), needsReview: z.boolean().optional() })
};
