import { attendanceMarkingService } from "./attendanceMarking.service.js";
import { attendanceSummaryService } from "./attendanceSummary.service.js";

/* Student attendance: the service is assembled from marking (attendanceMarking.service.js) and
   reading (attendanceSummary.service.js); the helpers other attendance services use live in
   attendanceHelpers.service.js and the policy in attendancePolicy.service.js */
export { ATTENDANCE_RECORDED } from "./attendanceMarking.service.js";
export {
  checkLock,
  closureOf,
  freeView,
  groupBy,
  loadSection,
  lockState,
  namesOf,
  overrideView,
  periodOf,
  policyForWrite,
  registerLabel,
  sectionLabel
} from "./attendanceHelpers.service.js";
export { attendancePolicyService } from "./attendancePolicy.service.js";

export const attendanceService = {
  record: attendanceMarkingService.record,
  removeMark: attendanceMarkingService.removeMark,
  register: attendanceSummaryService.register,
  sectionSummary: attendanceSummaryService.sectionSummary,
  sectionsTotals: attendanceSummaryService.sectionsTotals,
  studentAttendance: attendanceSummaryService.studentAttendance,
  absentPeriods: attendanceSummaryService.absentPeriods,
  excuseForLeave: attendanceMarkingService.excuseForLeave,
  editWindowDays: attendanceSummaryService.editWindowDays
};
