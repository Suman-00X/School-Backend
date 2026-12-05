import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { teacherController as controller } from "../controllers/teacher.controller.js";
import { TEACHER_PERMISSIONS as can } from "../permissions/teacher.permissions.js";
import { teacherValidators as rules } from "../validators/teacher.validator.js";
import { teacherResponses as out } from "../validators/teacher.responses.js";

/* /api/v1/users/teachers */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:teacherId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:teacherId", authorize(can.update), validate(rules.update), responds(out.profile), controller.update);

export default router;
