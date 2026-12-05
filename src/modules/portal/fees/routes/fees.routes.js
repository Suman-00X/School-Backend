import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { idempotent } from "../../../../common/http/idempotency.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { feesController as controller } from "../controllers/fees.controller.js";
import { FEES_PERMISSIONS as can } from "../permissions/fees.permissions.js";
import { feesValidators as rules } from "../validators/fees.validator.js";
import { feesResponses as out } from "../validators/fees.responses.js";

/* /api/v1/me: fees of the signed-in student or a parent's children */
const router = createRouter();

router.get(
  "/students/:studentId/fees",
  authorize(can.read),
  validate(rules.statement),
  responds(out.statement),
  controller.statement
);
router.get(
  "/students/:studentId/invoices/:invoiceId",
  authorize(can.read),
  validate(rules.invoice),
  responds(out.invoice),
  controller.invoice
);
router.post(
  "/students/:studentId/invoices/:invoiceId/payment-orders",
  authorize(can.pay),
  validate(rules.startPayment),
  idempotent("portal.fees.startPayment"),
  responds(out.order),
  controller.startPayment
);
router.post(
  "/payments/confirmations",
  authorize(can.pay),
  validate(rules.confirm),
  idempotent("portal.fees.confirmPayment"),
  responds(out.payment, { status: 200 }),
  controller.confirmPayment
);
router.get("/payments/:paymentId/receipt", authorize(can.read), validate(rules.receipt), controller.receipt);
router.get("/refunds/:refundId/receipt", authorize(can.read), validate(rules.refundReceipt), controller.refundReceipt);

export default router;
