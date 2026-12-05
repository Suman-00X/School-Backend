import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import academicYearRoutes from "./academic-years/routes/academicYear.routes.js";
import classRoutes from "./classes/routes/class.routes.js";
import subjectRoutes from "./subjects/routes/subject.routes.js";
import sectionRoutes from "./sections/routes/section.routes.js";
import sectionSubjectRoutes from "./section-subjects/routes/sectionSubject.routes.js";
import classSubjectRoutes from "./class-subjects/routes/classSubject.routes.js";
import subjectCodeRoutes from "./subject-codes/routes/subjectCode.routes.js";
import teacherAssignmentRoutes from "./teacher-assignments/routes/teacherAssignment.routes.js";
import enrollmentRoutes from "./enrollments/routes/enrollment.routes.js";
import examRoutes from "./exams/routes/exam.routes.js";
import marksRoutes from "./marks/routes/marks.routes.js";
import calendarRoutes from "./calendar/routes/calendar.routes.js";
import attendanceRoutes from "./attendance/routes/attendance.routes.js";
import periodRoutes from "./timetable/routes/period.routes.js";
import timetableRoutes from "./timetable/routes/timetable.routes.js";
import gradingRoutes from "./grading/routes/grading.routes.js";
import { resultPolicyAssignmentRoutes, resultPolicyRoutes } from "./result-policies/routes/resultPolicy.routes.js";
import { examPublicationRoutes, reportCardRoutes } from "./report-cards/routes/reportCard.routes.js";
import assessmentSchemeRoutes from "./assessment-schemes/routes/assessmentScheme.routes.js";
import homeworkRoutes from "./homework/routes/homework.routes.js";
import assessmentRoutes from "./assessments/routes/assessment.routes.js";
import schedulingRoutes from "./scheduling/routes/scheduling.routes.js";
import { examEligibilityExamRoutes, examEligibilityRoutes } from "./exam-eligibility/routes/examEligibility.routes.js";
import admitCardExamRoutes from "./admit-cards/routes/admitCard.routes.js";
import substitutionRoutes from "./substitutions/routes/substitution.routes.js";
import nepPolicyRoutes from "./nep-policy/routes/nepPolicy.routes.js";
import holisticProgressRoutes from "./holistic-progress/routes/holisticProgress.routes.js";
import certificateFormatRoutes from "./certificates/routes/certificateFormat.routes.js";
import certificateRoutes from "./certificates/routes/certificate.routes.js";
import behaviourCategoryRoutes from "./behaviour-remarks/routes/behaviourCategory.routes.js";
import behaviourFollowUpRoutes from "./behaviour-remarks/routes/behaviourFollowUp.routes.js";
import behaviourRemarkRoutes from "./behaviour-remarks/routes/behaviourRemark.routes.js";
import diaryRoutes from "./diary/routes/diary.routes.js";
import studentLeaveRoutes from "./student-leaves/routes/studentLeave.routes.js";

/* Academics module, mounted at /api/v1/academics */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("academics"));

router.use("/academic-years", academicYearRoutes);
router.use("/classes", classRoutes);
router.use("/subjects", subjectRoutes);
router.use("/sections", sectionRoutes);
router.use("/section-subjects", sectionSubjectRoutes);
router.use("/class-subjects", classSubjectRoutes);
router.use("/subject-codes", subjectCodeRoutes);
router.use("/teacher-assignments", teacherAssignmentRoutes);
router.use("/enrollments", enrollmentRoutes);
router.use("/exams", examRoutes);
/* /exams/:examId/result-publication… (report-cards owns publication and its snapshots) */
router.use("/exams", examPublicationRoutes);
/* /exams/:examId/eligibility… and /exams/:examId/admit-cards… */
router.use("/exams", examEligibilityExamRoutes);
router.use("/exams", admitCardExamRoutes);
router.use("/exam-eligibility", examEligibilityRoutes);
router.use("/marks", marksRoutes);
router.use("/calendar", calendarRoutes);
router.use("/attendance", attendanceRoutes);
router.use("/periods", periodRoutes);
router.use("/timetable", timetableRoutes);
router.use("/grade-scales", gradingRoutes);
router.use("/result-policies", resultPolicyRoutes);
router.use("/result-policy-assignments", resultPolicyAssignmentRoutes);
router.use("/report-cards", reportCardRoutes);
router.use("/assessment-schemes", assessmentSchemeRoutes);
router.use("/homework", homeworkRoutes);
router.use("/assessments", assessmentRoutes);
router.use("/scheduling", schedulingRoutes);
router.use("/substitutions", substitutionRoutes);
router.use("/nep-policy", nepPolicyRoutes);
router.use("/holistic-progress", holisticProgressRoutes);
router.use("/certificates", certificateRoutes);
router.use("/certificate-formats", certificateFormatRoutes);
router.use("/behaviour-remarks", behaviourRemarkRoutes);
router.use("/behaviour-categories", behaviourCategoryRoutes);
router.use("/behaviour-follow-ups", behaviourFollowUpRoutes);
router.use("/diary", diaryRoutes);
router.use("/student-leaves", studentLeaveRoutes);

export default router;
