import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLES } from "../../../../common/auth/roles.js";

/* Teachers are further limited to the sections they teach (teachingScope): daily and
   half-day registers by the class teacher or deputy; period registers by the timetabled
   teacher or any teacher of the section. Free periods: the class teacher or deputy.
   Missing registers: a teacher sees the ones they answer for. Low attendance: a teacher
   sees the sections they lead or teach.
   Reading registers and a child's attendance history: the office, management and teachers;
   not the accountant or the module managers (need-to-know, AR-C2A-1). */
export const ATTENDANCE_PERMISSIONS = definePermissions("academics.attendance", {
  record: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.TEACHER],
  read: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.STAFF, ROLES.TEACHER],
  readMissingRegisters: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.TEACHER],
  manageFreePeriods: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.TEACHER],
  managePolicy: [ROLES.ADMIN],
  /* Students under the low-attendance threshold: a teacher sees their own sections */
  readLowAttendance: {
    roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.TEACHER],
    label: "View students with low attendance"
  }
});
