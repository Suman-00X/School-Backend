import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { idempotent } from "../../../../common/http/idempotency.js";
import { tenantFromParam } from "../../../../common/tenancy/tenantContext.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { paymentController as controller } from "../controllers/payment.controller.js";
import { PAYMENT_PERMISSIONS as can } from "../permissions/payment.permissions.js";
import { paymentValidators as rules } from "../validators/payment.validator.js";
import { paymentResponses as out } from "../validators/payment.responses.js";

/* Money-moving writes accept an Idempotency-Key header (a retry returns the first result) */

/* /api/v1/finance/invoices/:invoiceId/payments (collect against an invoice) */
export const invoicePaymentRoutes = createRouter();
invoicePaymentRoutes.post(
  "/:invoiceId/payments",
  authorize(can.collect),
  validate(rules.recordOffline),
  idempotent("finance.payments.recordOffline"),
  responds(out.one),
  controller.recordOffline
);
invoicePaymentRoutes.post(
  "/:invoiceId/payment-orders",
  authorize(can.collect),
  validate(rules.createOrder),
  idempotent("finance.payments.createOrder"),
  responds(out.order),
  controller.createOrder
);

/* /api/v1/finance/payments */
export const paymentRoutes = createRouter();
paymentRoutes.post(
  "/confirmations",
  authorize(can.collect),
  validate(rules.confirm),
  idempotent("finance.payments.confirm"),
  responds(out.one, { status: 200 }),
  controller.confirm
);
paymentRoutes.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
paymentRoutes.get("/:paymentId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
paymentRoutes.get("/:paymentId/receipt", authorize(can.read), validate(rules.getById), controller.receipt);
paymentRoutes.post(
  "/:paymentId/refunds",
  authorize(can.refund),
  validate(rules.refund),
  idempotent("finance.payments.refund"),
  responds(out.refund),
  controller.refund
);
/* A counter payment recorded by mistake: reversed, receipt marked VOID (refunds are for money paid back) */
paymentRoutes.post(
  "/:paymentId/void",
  authorize(can.void),
  validate(rules.voidPayment),
  responds(out.one, { status: 200 }),
  controller.voidPayment
);

/* /api/v1/finance/students/:studentId/credit-refunds: pay a student's credit back (a refund like any other) */
export const studentRefundRoutes = createRouter();
studentRefundRoutes.post(
  "/:studentId/credit-refunds",
  authorize(can.refund),
  validate(rules.creditRefund),
  idempotent("finance.payments.creditRefund"),
  responds(out.refund),
  controller.creditRefund
);

/* /api/v1/finance/refunds */
export const refundRoutes = createRouter();
refundRoutes.get(
  "/",
  authorize(can.read),
  validate(rules.listRefunds),
  responds(out.refunds, { page: true }),
  controller.listRefunds
);
refundRoutes.get(
  "/:refundId",
  authorize(can.read),
  validate(rules.getRefund),
  responds(out.refund),
  controller.getRefund
);
refundRoutes.get("/:refundId/receipt", authorize(can.read), validate(rules.getRefund), controller.refundReceipt);
/* Maker-checker: an administrator approves (which pays it out) or rejects a request */
refundRoutes.post(
  "/:refundId/approval",
  authorize(can.approveRefund),
  validate(rules.approveRefund),
  responds(out.refund, { status: 200 }),
  controller.approveRefund
);
refundRoutes.post(
  "/:refundId/rejection",
  authorize(can.approveRefund),
  validate(rules.rejectRefund),
  responds(out.refund, { status: 200 }),
  controller.rejectRefund
);

/* /api/v1/public/payments/razorpay/:tenantId/webhook (no token: signed with the school's webhook secret) */
export const paymentWebhookRoutes = createRouter();
paymentWebhookRoutes.post(
  "/razorpay/:tenantId/webhook",
  validate(rules.webhook),
  tenantFromParam("tenantId"),
  responds(out.webhook, { status: 200 }),
  controller.webhook
);
