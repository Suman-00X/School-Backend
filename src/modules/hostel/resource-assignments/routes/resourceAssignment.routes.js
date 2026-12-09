import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resourceAssignmentController as controller } from "../controllers/resourceAssignment.controller.js";
import { RESOURCE_ASSIGNMENT_PERMISSIONS as can } from "../permissions/resourceAssignment.permissions.js";
import { resourceAssignmentValidators as rules } from "../validators/resourceAssignment.validator.js";
import { resourceAssignmentResponses as out } from "../validators/resourceAssignment.responses.js";

/* /api/v1/hostel/resource-assignments */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:assignmentId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:assignmentId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.post(
  "/:assignmentId/release",
  authorize(can.manage),
  validate(rules.release),
  responds(out.one, { status: 200 }),
  controller.release
);
router.post(
  "/:assignmentId/cancellation",
  authorize(can.manage),
  validate(rules.cancel),
  responds(out.one, { status: 200 }),
  controller.cancel
);

export default router;
