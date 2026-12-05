import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { sectionController as controller } from "../controllers/section.controller.js";
import { SECTION_PERMISSIONS as can } from "../permissions/section.permissions.js";
import { sectionValidators as rules } from "../validators/section.validator.js";
import { sectionResponses as out } from "../validators/section.responses.js";

/* /api/v1/academics/sections. `inYear`: current year, or X-Academic-Year-Id */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), inYear, responds(out.one), controller.create);
router.post(
  "/bulk",
  authorize(can.create),
  validate(rules.createMany),
  inYear,
  responds(out.created),
  controller.createMany
);
router.get("/", authorize(can.read), validate(rules.list), inYear, responds(out.many, { page: true }), controller.list);
router.get("/:sectionId", authorize(can.read), validate(rules.getById), responds(out.detail), controller.getById);
router.patch("/:sectionId", authorize(can.update), validate(rules.update), responds(out.one), controller.update);
/* Only a record created by mistake that nothing uses yet (409 names what does) */
router.delete("/:sectionId", authorize(can.remove), validate(rules.getById), responds(out.removed), controller.remove);

export default router;
