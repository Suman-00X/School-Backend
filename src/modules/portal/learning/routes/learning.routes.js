import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { learningController as controller } from "../controllers/learning.controller.js";
import { LEARNING_PERMISSIONS as can } from "../permissions/learning.permissions.js";
import { learningValidators as rules } from "../validators/learning.validator.js";
import { overviewResponses } from "../validators/overview.responses.js";
import { learningResponses as out } from "../validators/learning.responses.js";

/* /api/v1/me: what a student, parent or teacher sees about their own school life */
const router = createRouter();

router.get("/students", authorize(can.students), responds(out.students), controller.students);
/* The family home in one read: the students, their alerts and a summary card per child
   (current year; each part only when the caller may see its page) */
router.get("/overview", authorize(can.students), responds(overviewResponses.overview), controller.overview);
/* Children (or the student) under the school's low-attendance threshold, for the home warning */
router.get("/attendance-alerts", authorize(can.students), responds(out.attendanceAlerts), controller.attendanceAlerts);
/* Year-bound pages: the year in X-Academic-Year-Id (one the student was enrolled in), else the current one */
router.get(
  "/students/:studentId/timetable",
  authorize(can.students),
  validate(rules.student),
  inYear,
  responds(out.timetable),
  controller.timetable
);
router.get(
  "/students/:studentId/attendance",
  authorize(can.students),
  validate(rules.attendance),
  inYear,
  responds(out.attendance),
  controller.attendance
);
router.get(
  "/students/:studentId/report-cards",
  authorize(can.students),
  validate(rules.reportCards),
  inYear,
  controller.reportCards
);

router.get(
  "/students/:studentId/report-cards/pdf",
  authorize(can.students),
  validate(rules.reportCardPdf),
  controller.reportCardPdf
);

/* Admit cards the school has issued (exam eligibility met) */
router.get(
  "/students/:studentId/admit-cards",
  authorize(can.students),
  validate(rules.student),
  inYear,
  controller.admitCards
);
router.get(
  "/students/:studentId/admit-cards/:admitCardId/pdf",
  authorize(can.students),
  validate(rules.admitCard),
  controller.admitCardPdf
);

router.get(
  "/calendar",
  authorize(can.calendar),
  validate(rules.calendar),
  inYear,
  responds(out.calendar, { page: true }),
  controller.calendar
);

router.get("/teaching/timetable", authorize(can.teaching), responds(out.teacherTimetable), controller.teacherTimetable);
router.get("/teaching/sections", authorize(can.teaching), responds(out.teacherSections), controller.teacherSections);

export default router;
