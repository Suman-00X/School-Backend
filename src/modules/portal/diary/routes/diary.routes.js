import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { portalDiaryController as controller } from "../controllers/diary.controller.js";
import { PORTAL_DIARY_PERMISSIONS as can } from "../permissions/diary.permissions.js";
import { portalDiaryValidators as rules } from "../validators/diary.validator.js";
import { diaryResponses as out } from "../../../academics/diary/index.js";

/* /api/v1/me: the daily diary of the signed-in student or a parent's children */
const router = createRouter();

router.get(
  "/students/:studentId/diary/days",
  authorize(can.read),
  validate(rules.days),
  inYear,
  responds(out.familyDays),
  controller.days
);
router.get(
  "/students/:studentId/diary/day",
  authorize(can.read),
  validate(rules.day),
  inYear,
  responds(out.familyDay),
  controller.day
);
router.put(
  "/students/:studentId/diary/signature",
  authorize(can.sign),
  validate(rules.sign),
  inYear,
  responds(out.signature),
  controller.sign
);

export default router;
