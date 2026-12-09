import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { marksController as controller } from "../controllers/marks.controller.js";
import { MARKS_PERMISSIONS as can } from "../permissions/marks.permissions.js";
import { marksValidators as rules } from "../validators/marks.validator.js";
import { marksResponses as out } from "../validators/marks.responses.js";

/* /api/v1/academics/marks */
const router = createRouter();

/* Recording is idempotent per (student, paper): creates or updates */
router.post(
  "/",
  authorize(can.record),
  validate(rules.record),
  responds(out.one, { status: [201, 200], description: "201 for a new entry, 200 when an existing one was updated" }),
  controller.record
);
router.post(
  "/bulk",
  authorize(can.record),
  validate(rules.recordMany),
  responds(out.saved, { status: 200 }),
  controller.recordMany
);
router.get("/", authorize(can.read), validate(rules.list), inYear, responds(out.many, { page: true }), controller.list);
/* Clear one entry: the student has no result in the paper again (who may record it) */
router.delete("/:marksId", authorize(can.record), validate(rules.remove), responds(out.one), controller.remove);

export default router;
