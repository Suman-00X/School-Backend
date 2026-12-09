import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { hostels } from "../../hostels/models/hostel.schema.js";

/* What /api/v1/hostel/my-wardenship answers (AUD-174): each hostel the caller is warden of,
   who sleeps where today and the beds booked ahead (no fees, notes or who allocated) */
const Resident = z.object({
  allocationId: wire.id(),
  student: z.object({ id: wire.id(), name: z.string(), studentCode: z.string(), admissionNumber: z.string() }),
  room: z.object({ id: wire.id(), roomNumber: z.string(), floor: z.number().int().nullable() }),
  bedNumber: z.number().int(),
  fromDate: wire.date(),
  toDate: wire.date().nullable()
});

export const MyWardenship = named(
  "MyWardenship",
  z.object({
    hostel: tableRow(hostels).pick({ id: true, name: true, code: true, contactPhone: true }),
    residents: z.array(Resident),
    upcoming: z.array(Resident)
  })
);

export const myWardenshipResponses = { mine: z.array(MyWardenship) };
