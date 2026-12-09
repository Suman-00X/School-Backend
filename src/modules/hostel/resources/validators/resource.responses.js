import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { hostelResources } from "../models/hostelResource.schema.js";

/* What /api/v1/hostel/resources answers (AUD-174): lockers, cupboards, mess plans… with
   today's use */
export const HostelResource = named(
  "HostelResource",
  tableRow(hostelResources).extend({
    hostel: z.object({ id: wire.id(), name: z.string(), code: z.string() }),
    /* null: a hostel-wide resource */
    room: z.object({ id: wire.id(), roomNumber: z.string() }).nullable(),
    /* Holders today (or on the list's ?on= day), and the capacity left that day (null: no cap) */
    inUse: z.number().int(),
    available: z.number().int().nullable()
  })
);

export const resourceResponses = { one: HostelResource, many: z.array(HostelResource), removed: z.null() };
