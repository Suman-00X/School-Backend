import { sendFile } from "../../../../common/export/exporters.js";
import { created, ok, paginated } from "../../../../common/http/responses.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { paymentService } from "../services/payment.service.js";
import { receiptService } from "../services/receipt.service.js";
import { refundReceiptService } from "../services/refundReceipt.service.js";
import { refundLabel, refundService } from "../services/refund.service.js";

const outcome = refund =>
  ({
    REQUESTED: "requested",
    PROCESSED: "processed",
    PENDING: "submitted to the payment gateway"
  })[refund.status] ?? refund.status.toLowerCase();

const source = refund => (refund.payment ? `for receipt ${refund.payment.receiptNumber}` : "from the student's credit");

/* Amounts in messages as the school writes them, "₹400.00" (D-90) */
const moneyOf = async req => (await schoolFormat(req.context.tenantId)).money;

/* "Refund RFND26-000003 of ₹400.00 (approved and) processed for receipt RCPT26-000007";
   a request has no number yet: "Refund of ₹300.00 requested for receipt RCPT26-000004…" */
const refundMessage = (refund, money, { approved = false } = {}) =>
  refund.status === "REQUESTED"
    ? `Refund of ${money(refund.amount)} requested ${source(refund)}. An administrator must approve it before any money is paid back`
    : refund.status === "SUBMITTING"
      ? `Refund of ${money(refund.amount)} ${approved ? "approved and " : ""}sent to the payment gateway ${source(refund)}. ` +
        "The gateway has not answered yet; the refund is recorded as soon as it does"
      : `Refund ${refund.refundNumber} of ${money(refund.amount)} ${approved ? "approved and " : refund.autoApproved ? "(within the approval limit) " : ""}${outcome(refund)} ${source(refund)}`;

/* "Payment confirmed. Receipt RCPT26-000004. ₹200.00 more than the balance is kept as credit" */
const confirmedMessage = (payment, money) =>
  `Payment confirmed. Receipt ${payment.receiptNumber}` +
  (Number(payment.excessAmount) > 0 ? `. ${money(payment.excessAmount)} more than the balance is kept as credit` : "");

export const paymentController = {
  recordOffline: async (req, res) => {
    const payment = await paymentService.recordOffline(req.context, req.params.invoiceId, req.body, {
      idempotency: req.idempotency
    });
    return created(res, payment, `Payment received. Receipt ${payment.receiptNumber}`);
  },

  voidPayment: async (req, res) => {
    const payment = await paymentService.voidPayment(req.context, req.params.paymentId, req.body);
    return ok(
      res,
      payment,
      `Receipt ${payment.receiptNumber} voided. ${(await moneyOf(req))(payment.amount)} is due on ${payment.invoice?.invoiceNumber} again`
    );
  },

  createOrder: async (req, res) => {
    const order = await paymentService.createOnlineOrder(req.context, req.params.invoiceId, req.body, {
      idempotency: req.idempotency
    });
    return created(
      res,
      order,
      `Payment order created for ${(await moneyOf(req))(order.amount)} of ${order.invoiceNumber}`
    );
  },

  confirm: async (req, res) => {
    const payment = await paymentService.confirmOnline(req.context, req.body);
    return ok(res, payment, confirmedMessage(payment, await moneyOf(req)));
  },

  list: async (req, res) =>
    paginated(res, await paymentService.list(req.context, req.query), "Payments retrieved successfully"),

  getById: async (req, res) =>
    ok(res, await paymentService.getById(req.context, req.params.paymentId), "Payment retrieved successfully"),

  receipt: async (req, res) => {
    const { buffer, fileName } = await receiptService.pdf(req.context, req.params.paymentId);
    return sendFile(res, { buffer, fileName, format: "pdf" });
  },

  refund: async (req, res) => {
    const refund = await refundService.create(req.context, req.params.paymentId, req.body, {
      idempotency: req.idempotency
    });
    return created(res, refund, refundMessage(refund, await moneyOf(req)));
  },

  creditRefund: async (req, res) => {
    const refund = await refundService.requestCreditRefund(req.context, req.params.studentId, req.body, {
      idempotency: req.idempotency
    });
    return created(res, refund, refundMessage(refund, await moneyOf(req)));
  },

  listRefunds: async (req, res) =>
    paginated(res, await refundService.list(req.context, req.query), "Refunds retrieved successfully"),

  getRefund: async (req, res) =>
    ok(res, await refundService.getById(req.context, req.params.refundId), "Refund retrieved successfully"),

  approveRefund: async (req, res) => {
    const refund = await refundService.approve(req.context, req.params.refundId);
    return ok(res, refund, refundMessage(refund, await moneyOf(req), { approved: true }));
  },

  rejectRefund: async (req, res) => {
    const refund = await refundService.reject(req.context, req.params.refundId, req.body);
    return ok(
      res,
      refund,
      `${refundLabel(refund, await moneyOf(req))} rejected: ${refund.rejectionReason}. No money was paid back`
    );
  },

  refundReceipt: async (req, res) => {
    const { buffer, fileName } = await refundReceiptService.pdf(req.context, req.params.refundId);
    return sendFile(res, { buffer, fileName, format: "pdf" });
  },

  /* Razorpay -> us, for one school. Always 200 once the signature is valid, so it stops retrying. */
  webhook: async (req, res) => {
    const result = await paymentService.handleWebhook(
      req.params.tenantId,
      req.rawBody,
      req.get("x-razorpay-signature")
    );
    return ok(
      res,
      result,
      result.handled ? "Webhook processed" : result.needsReview ? "Webhook recorded for review" : "Webhook ignored"
    );
  }
};
