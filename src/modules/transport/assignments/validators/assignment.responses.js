import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { transportRouteStops } from "../../routes/models/route.schema.js";
import { TransportExpiredDocument, TransportStopFeeSlab } from "../../routes/validators/route.responses.js";
import { transportAssignments } from "../models/assignment.schema.js";

/* What /api/v1/transport/assignments answers (AUD-174) */
export const TransportAssignment = named(
  "TransportAssignment",
  tableRow(transportAssignments).extend({
    student: z.object({
      id: wire.id(),
      studentCode: z.string(),
      admissionNumber: z.string(),
      user: z.object({ firstName: z.string(), lastName: z.string() })
    }),
    route: z.object({ id: wire.id(), name: z.string(), code: z.string() }),
    stop: tableRow(transportRouteStops)
      .pick({
        id: true,
        name: true,
        sequence: true,
        pickupTime: true,
        dropTime: true,
        landmark: true,
        monthlyFee: true
      })
      .extend({ feeSlab: TransportStopFeeSlab, effectiveMonthlyFee: wire.money() }),
    /* A new or changed seat: the vehicle's documents that ran out (assigning still works) */
    vehicleExpiredDocuments: z.array(TransportExpiredDocument).optional()
  })
);

export const assignmentResponses = { one: TransportAssignment, many: z.array(TransportAssignment) };
