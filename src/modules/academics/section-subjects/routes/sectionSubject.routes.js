import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { sectionSubjectController as controller } from "../controllers/sectionSubject.controller.js";
import { SECTION_SUBJECT_PERMISSIONS as can } from "../permissions/sectionSubject.permissions.js";
import { sectionSubjectValidators as rules } from "../validators/sectionSubject.validator.js";
import { sectionSubjectResponses as out } from "../validators/sectionSubject.responses.js";

/* /api/v1/academics/section-subjects */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), inYear, responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), inYear, responds(out.many, { page: true }), controller.list);
router.delete(
  "/:sectionSubjectId",
  authorize(can.remove),
  validate(rules.remove),
  responds(out.removed),
  controller.remove
);

export default router;
