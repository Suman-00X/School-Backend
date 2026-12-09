import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { staffAttendanceController as controller } from "../controllers/staffAttendance.controller.js";
import { STAFF_ATTENDANCE_PERMISSIONS as can } from "../permissions/staffAttendance.permissions.js";
import { staffAttendanceValidators as rules } from "../validators/staffAttendance.validator.js";
import { staffAttendanceResponses as out } from "../validators/staffAttendance.responses.js";

/* /api/v1/hr/staff-attendance */
export const staffAttendanceRoutes = createRouter();

/* Idempotent per (employee, date) */
staffAttendanceRoutes.post(
  "/",
  authorize(can.record),
  validate(rules.record),
  responds(out.recorded, {
    status: [201, 200],
    description: "Recorded (201 when any mark is new, 200 when every mark was re-recorded)"
  }),
  controller.record
);
staffAttendanceRoutes.get(
  "/register",
  authorize(can.read),
  validate(rules.register),
  responds(out.register),
  controller.register
);
staffAttendanceRoutes.get(
  "/summary",
  authorize(can.read),
  validate(rules.summary),
  responds(out.summary),
  controller.summary
);

/* /api/v1/hr/me/attendance */
export const myAttendanceRoutes = createRouter();
myAttendanceRoutes.get(
  "/attendance",
  authorize(can.readOwn),
  validate(rules.mine),
  responds(out.mine),
  controller.mine
);
