import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { BOOKING_PHASES } from "../../shared/constants/hostel.constants.js";
import { HostelRef } from "../../hostels/validators/hostel.responses.js";
import { hostelRooms } from "../../rooms/models/hostelRoom.schema.js";
import { hostelAllocations } from "../models/hostelAllocation.schema.js";

/* What /api/v1/hostel/allocations, /bed-availability and /allocation-rollovers answer (AUD-174) */
export const HostelAllocation = named(
  "HostelAllocation",
  tableRow(hostelAllocations).extend({
    student: z.object({
      id: wire.id(),
      userId: wire.id(),
      studentCode: z.string(),
      admissionNumber: z.string(),
      user: z.object({ firstName: z.string(), lastName: z.string() })
    }),
    hostel: HostelRef,
    room: tableRow(hostelRooms).pick({
      id: true,
      roomNumber: true,
      floor: true,
      roomType: true,
      monthlyFee: true,
      status: true
    }),
    /* As of today */
    phase: z.enum(BOOKING_PHASES)
  })
);

/* A resource that could not follow the restored bed back, and why */
const NotRestored = z.object({
  assignmentId: wire.id(),
  resource: z.object({ id: wire.id(), name: z.string() }).nullable().optional(),
  reason: z.string()
});

/* POST …/cancellation: a booking made by a transfer gives back the bed the student moved from */
export const HostelAllocationCancelled = named(
  "HostelAllocationCancelled",
  HostelAllocation.extend({
    restoredAllocation: HostelAllocation.nullable(),
    resourcesNotRestored: z.array(NotRestored)
  })
);

/* GET /hostel/bed-availability: free beds per hostel and room type over a range */
export const HostelBedAvailability = named(
  "HostelBedAvailability",
  z.object({
    fromDate: wire.date(),
    /* null: open-ended */
    toDate: wire.date().nullable(),
    studentId: wire.id().nullable(),
    gender: z.string().nullable(),
    totals: z.object({
      hostels: z.number().int(),
      rooms: z.number().int(),
      capacity: z.number().int(),
      free: z.number().int()
    }),
    hostels: z.array(
      HostelRef.extend({
        rooms: z.array(
          tableRow(hostelRooms)
            .pick({ id: true, roomNumber: true, floor: true, roomType: true, monthlyFee: true, capacity: true })
            .extend({ free: z.number().int(), freeBeds: z.array(z.number().int()) })
        ),
        capacity: z.number().int(),
        free: z.number().int(),
        byRoomType: z.array(
          z.object({
            roomType: z.string().nullable(),
            rooms: z.number().int(),
            capacity: z.number().int(),
            free: z.number().int()
          })
        )
      })
    )
  })
);

const RolloverStudent = z.object({ id: wire.id(), studentCode: z.string(), name: z.string() });
const RolloverYear = z.object({ id: wire.id(), yearName: z.string(), startDate: wire.date(), endDate: wire.date() });
const RolloverResource = z.object({ id: wire.id(), name: z.string() }).nullable().optional();

/* POST /hostel/allocation-rollovers: who continues into the next year (dryRun: nothing saved) */
export const HostelRollover = named(
  "HostelRollover",
  z.object({
    fromAcademicYear: RolloverYear,
    toAcademicYear: RolloverYear,
    dryRun: z.boolean(),
    continued: z.array(
      z.object({ allocationId: wire.id(), student: RolloverStudent, bed: z.string(), newAllocationId: wire.id() })
    ),
    skipped: z.array(
      z.object({
        allocationId: wire.id(),
        student: RolloverStudent,
        /* null when the room no longer exists */
        bed: z.string().nullable(),
        reason: z.string()
      })
    ),
    /* null unless resources were included */
    resources: z
      .object({
        continued: z.array(
          z.object({
            assignmentId: wire.id(),
            resource: RolloverResource,
            newAssignmentId: wire.id(),
            student: RolloverStudent
          })
        ),
        skipped: z.array(
          z.object({
            assignmentId: wire.id(),
            resource: RolloverResource,
            reason: z.string(),
            student: RolloverStudent
          })
        )
      })
      .nullable()
  })
);

export const allocationResponses = {
  one: HostelAllocation,
  many: z.array(HostelAllocation),
  cancelled: HostelAllocationCancelled,
  availability: HostelBedAvailability,
  rollover: HostelRollover
};
