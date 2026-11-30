import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { behaviourFollowUpController as controller } from "../controllers/behaviourFollowUp.controller.js";
import { BEHAVIOUR_FOLLOW_UP_PERMISSIONS as can } from "../permissions/behaviourRemark.permissions.js";
import { behaviourFollowUpValidators as rules } from "../validators/behaviourRemark.validator.js";

/* /api/v1/academics/behaviour-follow-ups: follow-up actions on behaviour remarks, in the
   header's year (set one with POST /behaviour-remarks/:remarkId/follow-ups) */
const router = createRouter();

router.get("/", authorize(can.read), validate(rules.list), inYear, controller.list);
router.get("/assignees", authorize(can.manage), controller.assignees);
router.patch("/:followUpId", authorize(can.manage), validate(rules.update), inYear, controller.update);

export default router;
