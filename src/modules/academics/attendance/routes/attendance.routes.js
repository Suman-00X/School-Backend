import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { attendanceController as controller } from "../controllers/attendance.controller.js";
import { freePeriodController as freePeriods } from "../controllers/freePeriod.controller.js";
import { lowAttendanceController as lowAttendance } from "../controllers/lowAttendance.controller.js";
import { ATTENDANCE_PERMISSIONS as can } from "../permissions/attendance.permissions.js";
import { attendanceValidators as rules } from "../validators/attendance.validator.js";
import { attendanceResponses as out } from "../validators/attendance.responses.js";

/* /api/v1/academics/attendance. The section decides the academic year. */
const router = createRouter();

/* Recording is idempotent per (section, date, kind, period). The policy also sets the
   school's mode (DAILY, TWO_SESSIONS, PERIOD_WISE), the same for every class, from a date on. */
router.get("/policy", authorize(can.read), responds(out.policy), controller.getPolicy);
router.patch(
  "/policy",
  authorize(can.managePolicy),
  validate(rules.updatePolicy),
  responds(out.policyUpdated),
  controller.updatePolicy
);
router.post(
  "/",
  authorize(can.record),
  validate(rules.record),
  responds(out.recorded, { status: [201, 200], description: "201 for a new register, 200 when one was retaken" }),
  controller.record
);
router.get("/register", authorize(can.read), validate(rules.register), responds(out.register), controller.register);
/* Remove one student's mark: who may take the register, under the same lock; the
   register goes with its last mark */
router.delete(
  "/register/students/:studentId",
  authorize(can.record),
  validate(rules.removeMark),
  responds(out.markRemoved),
  controller.removeMark
);
router.get("/summary", authorize(can.read), validate(rules.summary), responds(out.summary), controller.summary);
/* Registers nobody took, and who answers for each. `inYear` unless sectionId names one. */
router.get(
  "/missing-registers",
  authorize(can.readMissingRegisters),
  validate(rules.missingRegisters),
  inYear,
  responds(out.missing),
  controller.missingRegisters
);
/* Covering a period today: my sections taking attendance by period, then one section's
   periods and subjects; then GET /register?…&periodNumber= opens the student list */
router.get("/cover", authorize(can.record), responds(out.coverSections), controller.coverSections);
router.get(
  "/cover/:sectionId",
  authorize(can.record),
  validate(rules.cover),
  responds(out.coverSection),
  controller.coverSection
);
/* Free periods: nobody of the section can take the period; idempotent per (section, date, period) */
router.get(
  "/free-periods",
  authorize(can.read),
  validate(rules.listFree),
  responds(out.freePeriods, { page: true }),
  freePeriods.list
);
router.post(
  "/free-periods",
  authorize(can.manageFreePeriods),
  validate(rules.markFree),
  responds(out.freePeriod, {
    status: [201, 200],
    description: "201 for a new free period, 200 when its reason was changed"
  }),
  freePeriods.mark
);
router.delete(
  "/free-periods/:freePeriodId",
  authorize(can.manageFreePeriods),
  validate(rules.removeFree),
  responds(out.freePeriod),
  freePeriods.remove
);
/* Students under the school's low-attendance threshold this year, by section */
router.get(
  "/low-attendance",
  authorize(can.readLowAttendance),
  validate(rules.lowAttendance),
  responds(out.lowAttendance),
  lowAttendance.list
);
router.get(
  "/students/:studentId",
  authorize(can.read),
  validate(rules.student),
  responds(out.student),
  controller.student
);

export default router;
