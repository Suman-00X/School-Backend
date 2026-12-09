import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { currentYearOnly } from "../../shared/middlewares/currentYearOnly.middleware.js";
import { portalBehaviourController as controller } from "../controllers/behaviour.controller.js";
import { PORTAL_BEHAVIOUR_PERMISSIONS as can } from "../permissions/behaviour.permissions.js";
import { portalBehaviourValidators as rules } from "../validators/behaviour.validator.js";
import { behaviourResponses as out } from "../../../academics/behaviour-remarks/index.js";

/* /api/v1/me: the behaviour log book of the signed-in student or a parent's children */
const router = createRouter();

router.get(
  "/students/:studentId/behaviour-remarks",
  authorize(can.read),
  validate(rules.list),
  inYear,
  responds(out.familyRemarks, { page: true }),
  controller.list
);
router.get(
  "/students/:studentId/behaviour-remarks/summary",
  authorize(can.read),
  validate(rules.summary),
  inYear,
  responds(out.summary),
  controller.summary
);
router.get(
  "/students/:studentId/behaviour-remarks/trends",
  authorize(can.read),
  validate(rules.trends),
  inYear,
  responds(out.familyTrends),
  controller.trends
);
router.post(
  "/students/:studentId/behaviour-remarks/:remarkId/acknowledgement",
  authorize(can.acknowledge),
  currentYearOnly,
  validate(rules.acknowledge),
  responds(out.familyAcknowledged, { status: 200 }),
  controller.acknowledge
);

export default router;
