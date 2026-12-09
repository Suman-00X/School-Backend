import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { transportVehicles } from "../models/vehicle.schema.js";

/* What /api/v1/transport/vehicles answers (AUD-174) */
export const TransportVehicleDocument = z.enum(["INSURANCE", "FITNESS_CERTIFICATE", "PERMIT"]);

export const TransportVehicle = named(
  "TransportVehicle",
  tableRow(transportVehicles).extend({
    /* Documents expiring within the window (?withinDays, default 30) or already expired */
    expiringDocuments: z.array(
      z.object({
        document: TransportVehicleDocument,
        label: z.string(),
        expiresOn: wire.date(),
        daysLeft: z.number().int(),
        isExpired: z.boolean()
      })
    ),
    /* The route it serves */
    route: z.object({ id: wire.id(), name: z.string(), code: z.string() }).nullable().optional()
  })
);

export const vehicleResponses = { one: TransportVehicle, many: z.array(TransportVehicle), removed: z.null() };
