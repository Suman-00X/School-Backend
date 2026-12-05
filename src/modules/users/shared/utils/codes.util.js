import { nextCode, pad } from "../../../../common/sequences/sequence.service.js";
import { todayIn, toYearYY } from "../../../../common/utils/date.util.js";

/* Human-readable codes for people, numbered per school */

/* The year (YY) of today in India, when no date is given: from 00:00 IST on 1 January the
   codes carry the new year, not 05:30 IST when UTC turns (AR-INT3-1) */
const thisYearYY = () => toYearYY(todayIn("Asia/Kolkata"));

/* STU26-1-000001: admission year, class order, serial */
export const nextStudentCode = (tenantId, { yearYY, classSequence }, options) =>
  nextCode(tenantId, `STUDENT-${yearYY}-${classSequence}`, n => `STU${yearYY}-${classSequence}-${pad(n, 6)}`, options);

/* ADM26-0001: the admitting academic year (its start year), serial (grows past 9999) */
export const admissionNumberScope = yearYY => `ADMISSION-${yearYY}`;
export const formatAdmissionNumber = (yearYY, n) => `ADM${yearYY}-${pad(n, 4)}`;
export const nextAdmissionNumber = (tenantId, yearYY, options) =>
  nextCode(tenantId, admissionNumberScope(yearYY), n => formatAdmissionNumber(yearYY, n), options);

/* TCHR24-000001: joining year, serial */
export const nextTeacherCode = (tenantId, joiningDate, options) => {
  const yy = joiningDate ? toYearYY(joiningDate) : thisYearYY();
  return nextCode(tenantId, `TEACHER-${yy}`, n => `TCHR${yy}-${pad(n, 6)}`, options);
};

/* STF24-000001: joining year, serial */
export const nextStaffCode = (tenantId, joiningDate, options) => {
  const yy = joiningDate ? toYearYY(joiningDate) : thisYearYY();
  return nextCode(tenantId, `STAFF-${yy}`, n => `STF${yy}-${pad(n, 6)}`, options);
};

/* PRT26-000001: registration year, serial */
export const nextParentCode = (tenantId, yearYY = thisYearYY(), options) =>
  nextCode(tenantId, `PARENT-${yearYY}`, n => `PRT${yearYY}-${pad(n, 6)}`, options);
