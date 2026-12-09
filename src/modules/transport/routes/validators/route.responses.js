import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { TransportVehicleDocument } from "../../vehicles/validators/vehicle.responses.js";
import { transportVehicles } from "../../vehicles/models/vehicle.schema.js";
import { transportRouteStops, transportRoutes } from "../models/route.schema.js";

/* What /api/v1/transport/routes answers (AUD-174) */

/* Documents that ran out (seats can still be assigned; the office is warned) */
export const TransportExpiredDocument = named(
  "TransportExpiredDocument",
  z.object({ document: TransportVehicleDocument, label: z.string(), expiresOn: wire.date() })
);

export const TransportRouteVehicle = named(
  "TransportRouteVehicle",
  tableRow(transportVehicles).pick({
    id: true,
    registrationNumber: true,
    make: true,
    model: true,
    capacity: true,
    status: true,
    driverName: true,
    driverPhone: true,
    attendantName: true,
    attendantPhone: true,
    insuranceExpiresOn: true,
    fitnessCertificateExpiresOn: true,
    permitExpiresOn: true
  })
);

export const TransportStopFeeSlab = named(
  "TransportStopFeeSlab",
  z.object({ id: wire.id(), name: z.string(), monthlyFee: wire.money() }).nullable()
);

export const TransportRouteStop = named(
  "TransportRouteStop",
  tableRow(transportRouteStops).extend({
    feeSlab: TransportStopFeeSlab,
    /* What the stop is billed at a month: its slab's fee when it has one, else its own */
    effectiveMonthlyFee: wire.money(),
    /* Students riding from it in the year (one route, not the list) */
    assignedCount: z.number().int().optional()
  })
);

export const TransportRoute = named(
  "TransportRoute",
  tableRow(transportRoutes).extend({
    vehicle: TransportRouteVehicle.extend({ expiredDocuments: z.array(TransportExpiredDocument) }).nullable(),
    stops: z.array(TransportRouteStop),
    /* Seats in the request's year (or the current one); null without a vehicle or a year */
    occupancy: z.object({
      academicYearId: wire.id().nullable(),
      yearName: z.string().nullable(),
      capacity: z.number().int().nullable(),
      assigned: z.number().int(),
      available: z.number().int().nullable()
    })
  })
);

export const routeResponses = { one: TransportRoute, many: z.array(TransportRoute), removed: z.null() };
