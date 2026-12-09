import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import { STAFF_ATTENDANCE_STATUSES } from "../constants/hr.constants.js";

/* Shapes the HR answers share (AUD-174) */

/* An employee as HR records embed them */
export const HrPerson = named(
  "HrPerson",
  z.object({ id: wire.id(), firstName: z.string(), lastName: z.string(), role: z.string() })
);

/* Days by attendance status: { PRESENT, ABSENT, HALF_DAY, LEAVE, ON_DUTY } */
export const StaffAttendanceCounts = named(
  "StaffAttendanceCounts",
  z.object(Object.fromEntries(STAFF_ATTENDANCE_STATUSES.map(status => [status, z.number().int()])))
);
