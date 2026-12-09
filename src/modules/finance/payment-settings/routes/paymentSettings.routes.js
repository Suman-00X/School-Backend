import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { paymentSettingsController as controller } from "../controllers/paymentSettings.controller.js";
import { PAYMENT_SETTINGS_PERMISSIONS as can } from "../permissions/paymentSettings.permissions.js";
import { paymentSettingsValidators as rules } from "../validators/paymentSettings.validator.js";
import { paymentSettingsResponses as out } from "../validators/paymentSettings.responses.js";

/* /api/v1/finance/payment-settings: the school's Razorpay keys (a singleton) */
const router = createRouter();

router.get("/", authorize(can.read), responds(out.one), controller.get);
router.put("/", authorize(can.manage), validate(rules.replace), responds(out.one), controller.replace);
router.delete("/", authorize(can.manage), responds(out.one), controller.remove);
router.post("/connection-test", authorize(can.manage), responds(out.one, { status: 200 }), controller.testConnection);

export default router;
