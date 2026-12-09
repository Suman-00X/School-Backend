import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { gradingController as controller } from "../controllers/grading.controller.js";
import { GRADING_PERMISSIONS as can } from "../permissions/grading.permissions.js";
import { gradingValidators as rules } from "../validators/grading.validator.js";
import { gradeScaleResponses as out } from "../validators/gradeScale.responses.js";

/* /api/v1/academics/grade-scales */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/templates", authorize(can.read), validate(rules.templates), responds(out.templates), controller.templates);
router.get("/:gradeScaleId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:gradeScaleId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete(
  "/:gradeScaleId",
  authorize(can.manage),
  validate(rules.remove),
  responds(out.removed),
  controller.remove
);

export default router;
