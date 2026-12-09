import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { HrPerson } from "../../shared/validators/hr.responses.js";
import { leaveRequests, leaveTypes } from "../models/leave.schema.js";

/* What /api/v1/hr/leave-types, /hr/leave-requests, /hr/leave-balances and /hr/me answer
   (AUD-174). Days are working days (0.5 for a half day) */
export const LeaveType = named("LeaveType", tableRow(leaveTypes));

export const LeaveRequest = named(
  "LeaveRequest",
  tableRow(leaveRequests).extend({
    leaveType: LeaveType.pick({ id: true, name: true, code: true, isPaid: true }),
    user: HrPerson
  })
);

/* A calendar year's balance per leave type */
export const LeaveBalances = named(
  "LeaveBalances",
  z.object({
    userId: wire.id(),
    year: z.number().int(),
    balances: z.array(
      z.object({
        leaveTypeId: wire.id(),
        code: z.string(),
        name: z.string(),
        isPaid: z.boolean(),
        quota: z.number(),
        /* Approved */
        used: z.number(),
        pending: z.number(),
        remaining: z.number()
      })
    )
  })
);

export const leaveResponses = {
  type: LeaveType,
  types: z.array(LeaveType),
  request: LeaveRequest,
  requests: z.array(LeaveRequest),
  /* Approving marks the counted days on the staff register */
  decided: named("LeaveRequestDecided", LeaveRequest.extend({ markedDates: z.array(wire.date()) })),
  /* Cancelling clears the days approval had marked */
  cancelled: named("LeaveRequestCancelled", LeaveRequest.extend({ clearedDates: z.array(wire.date()) })),
  balances: LeaveBalances,
  removed: z.null()
};
