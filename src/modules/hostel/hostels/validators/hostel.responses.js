import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { ALL_ROLES } from "../../../../common/auth/roles.js";
import { ROOM_STATUSES } from "../../shared/constants/hostel.constants.js";
import { hostels } from "../models/hostel.schema.js";

/* What /api/v1/hostel/hostels answers (AUD-174) */
export const HostelRef = named(
  "HostelRef",
  tableRow(hostels).pick({ id: true, name: true, code: true, residentGender: true })
);

export const Hostel = named(
  "Hostel",
  tableRow(hostels).extend({
    warden: z
      .object({
        id: wire.id(),
        firstName: z.string(),
        lastName: z.string(),
        email: z.string().nullable(),
        phone: z.string().nullable(),
        role: z.enum(ALL_ROLES)
      })
      .nullable()
  })
);

/* GET /hostel/hostels/:hostelId/occupancy: beds taken and free in every room on one day */
export const HostelOccupancy = named(
  "HostelOccupancy",
  z.object({
    hostel: HostelRef,
    on: wire.date(),
    totals: z.object({
      rooms: z.number().int(),
      capacity: z.number().int(),
      occupied: z.number().int(),
      free: z.number().int(),
      /* Beds a new resident can have from the day on (room AVAILABLE, no later booking) */
      allocatable: z.number().int()
    }),
    rooms: z.array(
      z.object({
        id: wire.id(),
        roomNumber: z.string(),
        floor: z.number().int().nullable(),
        roomType: z.string().nullable(),
        status: z.enum(ROOM_STATUSES),
        capacity: z.number().int(),
        occupied: z.number().int(),
        free: z.number().int(),
        freeBeds: z.array(z.number().int()),
        allocatable: z.number().int(),
        /* Free beds already booked from a later day, with the first such day */
        bookedLater: z.array(z.object({ bedNumber: z.number().int(), fromDate: wire.date() })),
        occupants: z.array(
          z.object({
            bedNumber: z.number().int(),
            allocationId: wire.id(),
            toDate: wire.date().nullable(),
            student: z.object({ id: wire.id(), studentCode: z.string(), name: z.string() })
          })
        )
      })
    )
  })
);

export const hostelResponses = {
  one: Hostel,
  many: z.array(Hostel),
  occupancy: HostelOccupancy,
  removed: z.null()
};
