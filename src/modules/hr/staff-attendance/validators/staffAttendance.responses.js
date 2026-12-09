import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import { STAFF_ATTENDANCE_STATUSES } from "../../shared/constants/hr.constants.js";
import { StaffAttendanceCounts } from "../../shared/validators/hr.responses.js";

/* What /api/v1/hr/staff-attendance and /hr/me/attendance answer (AUD-174). Times are "09:05" */

/* An employee as the HR directory lists them */
const employee = {
  userId: wire.id(),
  name: z.string(),
  email: z.string().nullable(),
  role: z.string(),
  employeeCode: z.string().nullable(),
  designation: z.string().nullable(),
  department: z.string().nullable()
};

/* A day's mark; every field null when not marked */
const mark = {
  status: z.enum(STAFF_ATTENDANCE_STATUSES).nullable(),
  checkIn: z.string().nullable(),
  checkOut: z.string().nullable(),
  remarks: z.string().nullable(),
  /* Marked by an approved leave request */
  leaveRequestId: wire.id().nullable()
};

/* Days marked, and days worked (HALF_DAY counts as half) */
const totals = { counts: StaffAttendanceCounts, marked: z.number().int(), daysPresent: z.number() };

export const StaffAttendanceRecorded = named(
  "StaffAttendanceRecorded",
  z.object({ date: wire.date(), created: z.number().int(), updated: z.number().int(), counts: StaffAttendanceCounts })
);

export const StaffAttendanceRegister = named(
  "StaffAttendanceRegister",
  z.object({
    date: wire.date(),
    /* Why the school is closed that day (WEEKLY_OFF, HOLIDAY…), or null */
    closure: z.string().nullable(),
    /* The day's month has finalized payroll: its marks can no longer change */
    payrollFinalized: z.boolean(),
    summary: z.object({
      employees: z.number().int(),
      marked: z.number().int(),
      unmarked: z.number().int(),
      counts: StaffAttendanceCounts
    }),
    employees: z.array(z.object({ ...employee, ...mark }))
  })
);

export const StaffAttendanceSummary = named(
  "StaffAttendanceSummary",
  z.object({
    from: wire.date(),
    to: wire.date(),
    workingDays: z.number().int(),
    employees: z.array(z.object({ ...employee, ...totals }))
  })
);

export const MyStaffAttendance = named(
  "MyStaffAttendance",
  z.object({
    userId: wire.id(),
    from: wire.date(),
    to: wire.date(),
    ...totals,
    /* Marked days only */
    days: z.array(z.object({ date: wire.date(), ...mark, status: z.enum(STAFF_ATTENDANCE_STATUSES) }))
  })
);

export const staffAttendanceResponses = {
  recorded: StaffAttendanceRecorded,
  register: StaffAttendanceRegister,
  summary: StaffAttendanceSummary,
  mine: MyStaffAttendance
};
