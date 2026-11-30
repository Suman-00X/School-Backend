import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { reportController as controller } from "../controllers/report.controller.js";
import { REPORT_PERMISSIONS as can } from "../permissions/report.permissions.js";
import { reportValidators as rules } from "../validators/report.validator.js";

/* /api/v1/helpdesk/reports */
const router = createRouter();

router.get("/summary", authorize(can.read), validate(rules.summary), controller.summary);

export default router;
