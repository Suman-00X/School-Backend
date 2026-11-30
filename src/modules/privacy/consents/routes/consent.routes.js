import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { consentController as controller } from "../controllers/consent.controller.js";
import { CONSENT_PERMISSIONS as can } from "../permissions/consent.permissions.js";
import { consentValidators as rules } from "../validators/consent.validator.js";

/* /api/v1/privacy/consents: parents' consents per child and purpose (append-only records) */
const router = createRouter();

/* ?studentId=: one student's status per purpose and the history */
router.get("/", authorize(can.read), validate(rules.forStudent), controller.forStudent);
/* Every student's status per purpose (a section, or the school) */
router.get("/overview", authorize(can.read), validate(rules.overview), controller.overview);
router.post("/", authorize(can.record), validate(rules.record), controller.record);

export default router;
