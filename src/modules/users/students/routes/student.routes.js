import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { studentController as controller } from "../controllers/student.controller.js";
import { studentParentController as parents } from "../controllers/studentParent.controller.js";
import { STUDENT_PERMISSIONS as can } from "../permissions/student.permissions.js";
import { studentValidators as rules } from "../validators/student.validator.js";
import { studentResponses as out } from "../validators/student.responses.js";

/* /api/v1/users/students */
const router = createRouter();

/* Creating a student is an admission */
router.post("/", authorize(can.admit), validate(rules.admit), responds(out.admission), controller.admit);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:studentId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:studentId", authorize(can.update), validate(rules.update), responds(out.profile), controller.update);

/* /api/v1/users/students/:studentId/parents */
router.get(
  "/:studentId/parents",
  authorize(can.readParents),
  validate(rules.listParents),
  responds(out.parents, { page: true }),
  parents.list
);
router.post(
  "/:studentId/parents",
  authorize(can.manageParents),
  validate(rules.linkParent),
  responds(out.parentLink),
  parents.link
);
router.delete(
  "/:studentId/parents/:parentId",
  authorize(can.manageParents),
  validate(rules.unlinkParent),
  responds(out.removed),
  parents.unlink
);

export default router;
