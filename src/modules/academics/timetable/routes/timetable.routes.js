import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { timetableController as controller } from "../controllers/timetable.controller.js";
import { TIMETABLE_PERMISSIONS as can } from "../permissions/timetable.permissions.js";
import { timetableValidators as rules } from "../validators/timetable.validator.js";
import { timetableResponses as out } from "../validators/timetable.responses.js";

/* /api/v1/academics/timetable */
const router = createRouter();

router.post("/slots", authorize(can.manage), validate(rules.createSlot), responds(out.slot), controller.create);
router.patch(
  "/slots/:slotId",
  authorize(can.manage),
  validate(rules.updateSlot),
  responds(out.slot),
  controller.update
);
router.delete(
  "/slots/:slotId",
  authorize(can.manage),
  validate(rules.removeSlot),
  responds(out.slotRemoved),
  controller.remove
);

router.get(
  "/sections/:sectionId",
  authorize(can.read),
  validate(rules.sectionGrid),
  responds(out.section),
  controller.forSection
);
router.get(
  "/teachers/:teacherId",
  authorize(can.read),
  validate(rules.teacherGrid),
  inYear,
  responds(out.teacher),
  controller.forTeacher
);

export default router;
