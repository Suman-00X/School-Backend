import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { transportRouteStops } from "../../routes/models/route.schema.js";
import { TransportRouteVehicle } from "../../routes/validators/route.responses.js";
import { ASSIGNMENT_DIRECTIONS } from "../../shared/constants/transport.constants.js";

/* What /api/v1/transport/routes/:routeId/roster answers as JSON (AUD-174; ?format=csv|xlsx
   sends a file): who rides from each stop in the year */
export const TransportRoster = named(
  "TransportRoster",
  z.object({
    route: z.object({ id: wire.id(), name: z.string(), code: z.string(), description: z.string().nullable() }),
    vehicle: TransportRouteVehicle.nullable(),
    academicYear: z.object({ id: wire.id(), yearName: z.string() }),
    occupancy: z.object({
      capacity: z.number().int().nullable(),
      assigned: z.number().int(),
      available: z.number().int().nullable()
    }),
    stops: z.array(
      tableRow(transportRouteStops)
        .pick({ id: true, sequence: true, name: true, landmark: true, pickupTime: true, dropTime: true })
        .extend({
          students: z.array(
            z.object({
              assignmentId: wire.id(),
              studentId: wire.id(),
              studentCode: z.string().nullable(),
              name: z.string(),
              /* "Class 1-A"; null when not enrolled in the year */
              classSection: z.string().nullable(),
              rollNumber: z.string().nullable(),
              direction: z.enum(ASSIGNMENT_DIRECTIONS),
              /* The primary contact (or the first linked parent) */
              parentName: z.string().nullable(),
              parentPhone: z.string().nullable()
            })
          )
        })
    )
  })
);

export const rosterResponses = { route: TransportRoster };
