import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { currentYearOnly } from "../../shared/middlewares/currentYearOnly.middleware.js";
import { portalLeaveController as controller } from "../controllers/leaveRequest.controller.js";
import { PORTAL_LEAVE_PERMISSIONS as can } from "../permissions/leaveRequest.permissions.js";
import { portalLeaveValidators as rules } from "../validators/leaveRequest.validator.js";
import { studentLeaveResponses as out } from "../../../academics/student-leaves/index.js";

/* /api/v1/me: a parent's leave requests for their children. Applying picks the year the
   dates fall in; the list is the header's year. */
const router = createRouter();

router.get(
  "/students/:studentId/leave-requests",
  authorize(can.read),
  validate(rules.list),
  inYear,
  responds(out.familyMany, { page: true }),
  controller.list
);
/* Writes: refused while the family looks at another year (X-Academic-Year-Id), see currentYearOnly */
router.post(
  "/students/:studentId/leave-requests",
  authorize(can.apply),
  currentYearOnly,
  validate(rules.apply),
  responds(out.family),
  controller.apply
);
router.post(
  "/students/:studentId/leave-requests/:requestId/cancellation",
  authorize(can.cancel),
  currentYearOnly,
  validate(rules.cancel),
  responds(out.family, { status: 200 }),
  controller.cancel
);

export default router;
