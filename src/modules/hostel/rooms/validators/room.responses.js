import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { HostelRef } from "../../hostels/validators/hostel.responses.js";
import { hostelRooms } from "../models/hostelRoom.schema.js";

/* What /api/v1/hostel/rooms answers (AUD-174): with today's occupied and free beds */
export const HostelRoom = named(
  "HostelRoom",
  tableRow(hostelRooms).extend({
    hostel: HostelRef,
    occupied: z.number().int(),
    /* Bed numbers free today */
    freeBeds: z.array(z.number().int())
  })
);

export const roomResponses = { one: HostelRoom, many: z.array(HostelRoom), removed: z.null() };
