import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { BOOKING_PHASES } from "../../shared/constants/hostel.constants.js";
import { hostels } from "../../hostels/models/hostel.schema.js";
import { hostelResources } from "../../resources/models/hostelResource.schema.js";
import { hostelRooms } from "../../rooms/models/hostelRoom.schema.js";

/* What /api/v1/hostel/my-hostel answers (AUD-174): per student the family (or the student)
   sees, today's bed (or null), beds booked ahead, and current and upcoming resources */
const MyHostelBed = z.object({
  id: wire.id(),
  phase: z.enum(BOOKING_PHASES),
  fromDate: wire.date(),
  toDate: wire.date().nullable(),
  bedNumber: z.number().int(),
  hostel: tableRow(hostels).pick({ id: true, name: true, code: true, address: true, contactPhone: true }),
  room: tableRow(hostelRooms).pick({
    id: true,
    roomNumber: true,
    floor: true,
    roomType: true,
    monthlyFee: true,
    status: true
  }),
  warden: z.object({ name: z.string(), phone: z.string().nullable() }).nullable()
});

export const MyHostel = named(
  "MyHostel",
  z.object({
    student: z.object({ id: wire.id(), studentCode: z.string(), name: z.string() }),
    current: MyHostelBed.nullable(),
    upcoming: z.array(MyHostelBed),
    resources: z.array(
      z.object({
        id: wire.id(),
        phase: z.enum(BOOKING_PHASES),
        fromDate: wire.date(),
        toDate: wire.date().nullable(),
        /* Tied to the bed (ends with it) */
        withBed: z.boolean(),
        resource: tableRow(hostelResources).pick({
          id: true,
          name: true,
          resourceType: true,
          customType: true,
          monthlyFee: true
        })
      })
    )
  })
);

export const myHostelResponses = { mine: z.array(MyHostel) };
