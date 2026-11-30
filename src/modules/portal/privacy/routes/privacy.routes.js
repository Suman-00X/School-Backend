import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { portalPrivacyController as controller } from "../controllers/privacy.controller.js";
import { PORTAL_PRIVACY_PERMISSIONS as can } from "../permissions/privacy.permissions.js";
import { portalPrivacyValidators as rules } from "../validators/privacy.validator.js";

/* /api/v1/me: the privacy notice and its acknowledgement (everyone), a child's consents (families) */
const router = createRouter();

router.get("/privacy", authorize(can.read), controller.me);
router.post(
  "/privacy/acknowledgements",
  authorize(can.acknowledge),
  validate(rules.acknowledge),
  controller.acknowledge
);
router.get("/privacy/data", authorize(can.readData), validate(rules.myData), controller.myData);
router.post("/privacy/requests", authorize(can.request), validate(rules.request), controller.request);
router.get("/students/:studentId/data", authorize(can.readChildData), validate(rules.childData), controller.childData);
router.get("/students/:studentId/consents", authorize(can.readConsents), validate(rules.consents), controller.consents);
router.put(
  "/students/:studentId/consents/:purpose",
  authorize(can.changeConsents),
  validate(rules.changeConsent),
  controller.changeConsent
);

export default router;
