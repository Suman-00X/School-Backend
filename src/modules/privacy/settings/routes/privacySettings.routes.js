import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { privacySettingsController as controller } from "../controllers/privacySettings.controller.js";
import { PRIVACY_SETTINGS_PERMISSIONS as can } from "../permissions/privacySettings.permissions.js";
import { privacySettingsValidators as rules } from "../validators/privacySettings.validator.js";

/* /api/v1/privacy/settings: the school's retention schedule (and, later, its privacy contact) */
const router = createRouter();

router.get("/", authorize(can.read), controller.get);
router.patch("/", authorize(can.update), validate(rules.update), controller.update);

export default router;
