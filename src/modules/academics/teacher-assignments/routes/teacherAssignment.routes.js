import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { teacherAssignmentController as controller } from "../controllers/teacherAssignment.controller.js";
import { TEACHER_ASSIGNMENT_PERMISSIONS as can } from "../permissions/teacherAssignment.permissions.js";
import { teacherAssignmentValidators as rules } from "../validators/teacherAssignment.validator.js";
import { teacherAssignmentResponses as out } from "../validators/teacherAssignment.responses.js";

/* /api/v1/academics/teacher-assignments */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), inYear, responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), inYear, responds(out.many, { page: true }), controller.list);
router.delete(
  "/:assignmentId",
  authorize(can.remove),
  validate(rules.remove),
  responds(out.removed),
  controller.remove
);

export default router;
