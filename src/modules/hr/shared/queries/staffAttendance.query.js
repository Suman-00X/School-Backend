import { between } from "drizzle-orm";
import { staffAttendance } from "../../staff-attendance/models/staffAttendance.schema.js";
import { staffAttendanceRepository } from "../../staff-attendance/repositories/staffAttendance.repository.js";

/* Every employee's marks in [from, to] (payroll, substitution planning). A read only (the staff
   attendance table): other modules use it without loading the hr services, which depend on the
   academic calendar (AR-CQB-3). */
export const staffMarksInRange = (ctx, from, to, { dbc } = {}) =>
  staffAttendanceRepository.findMany(ctx.tenantId, {
    conditions: [between(staffAttendance.date, from, to)],
    dbc
  });
