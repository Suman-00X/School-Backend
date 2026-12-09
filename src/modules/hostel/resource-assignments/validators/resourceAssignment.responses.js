import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { BOOKING_PHASES } from "../../shared/constants/hostel.constants.js";
import { hostelAllocations } from "../../allocations/models/hostelAllocation.schema.js";
import { hostelResources } from "../../resources/models/hostelResource.schema.js";
import { hostelResourceAssignments } from "../models/hostelResourceAssignment.schema.js";

/* What /api/v1/hostel/resource-assignments answers (AUD-174) */
const Room = z.object({ id: wire.id(), roomNumber: z.string(), floor: z.number().int().nullable() });

export const HostelResourceAssignment = named(
  "HostelResourceAssignment",
  tableRow(hostelResourceAssignments).extend({
    resource: tableRow(hostelResources)
      .pick({
        id: true,
        hostelId: true,
        roomId: true,
        name: true,
        resourceType: true,
        customType: true,
        capacity: true,
        monthlyFee: true
      })
      .extend({ room: Room.nullable() }),
    student: z.object({
      id: wire.id(),
      studentCode: z.string(),
      admissionNumber: z.string(),
      user: z.object({ firstName: z.string(), lastName: z.string() })
    }),
    /* The bed it is tied to, if any */
    allocation: tableRow(hostelAllocations)
      .pick({ id: true, roomId: true, bedNumber: true, fromDate: true, toDate: true, status: true })
      .extend({ room: Room })
      .nullable(),
    phase: z.enum(BOOKING_PHASES),
    /* The bed's room, else the resource's own room (null: a hostel-wide resource) */
    room: Room.nullable()
  })
);

export const resourceAssignmentResponses = {
  one: HostelResourceAssignment,
  many: z.array(HostelResourceAssignment)
};
