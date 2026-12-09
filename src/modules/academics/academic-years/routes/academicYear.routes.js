import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { academicYearController as controller } from "../controllers/academicYear.controller.js";
import { ACADEMIC_YEAR_PERMISSIONS as can } from "../permissions/academicYear.permissions.js";
import { academicYearValidators as rules } from "../validators/academicYear.validator.js";
import { academicYearResponses as out } from "../validators/academicYear.responses.js";

/* /api/v1/academics/academic-years */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/current", authorize(can.read), responds(out.one), controller.getCurrent);
router.get("/:academicYearId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:academicYearId", authorize(can.update), validate(rules.update), responds(out.one), controller.update);
/* Only a record created by mistake that nothing uses yet (409 names what does) */
router.delete(
  "/:academicYearId",
  authorize(can.remove),
  validate(rules.getById),
  responds(out.removed),
  controller.remove
);
router.post(
  "/:academicYearId/archival",
  authorize(can.archive),
  validate(rules.getById),
  responds(out.one, { status: 200 }),
  controller.archive
);
router.delete(
  "/:academicYearId/archival",
  authorize(can.archive),
  validate(rules.getById),
  responds(out.one),
  controller.restore
);

export default router;
