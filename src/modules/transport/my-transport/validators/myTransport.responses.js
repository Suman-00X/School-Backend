import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import { ASSIGNMENT_DIRECTIONS, VEHICLE_STATUSES } from "../../shared/constants/transport.constants.js";

/* What /api/v1/transport/my-transport answers (AUD-174): one entry per student the family
   (or the student) sees; transport is null without an active assignment */
const Contact = z.object({ name: z.string().nullable(), phone: z.string().nullable() }).nullable();

export const MyTransport = named(
  "MyTransport",
  z.object({
    student: z.object({
      id: wire.id(),
      studentCode: z.string(),
      firstName: z.string().nullable(),
      lastName: z.string().nullable()
    }),
    transport: z
      .object({
        assignmentId: wire.id(),
        direction: z.enum(ASSIGNMENT_DIRECTIONS),
        startDate: wire.date(),
        endDate: wire.date().nullable(),
        route: z.object({ id: wire.id(), name: z.string(), code: z.string() }),
        stop: z.object({
          id: wire.id(),
          name: z.string(),
          sequence: z.number().int(),
          landmark: z.string().nullable(),
          /* null when the student does not ride that way */
          pickupTime: z.string().nullable(),
          dropTime: z.string().nullable(),
          /* Billed a month: the stop's fee slab's fee when it has one */
          monthlyFee: wire.money(),
          feeSlabName: z.string().nullable()
        }),
        /* null while the route has no vehicle */
        vehicle: z
          .object({
            registrationNumber: z.string(),
            make: z.string().nullable(),
            model: z.string().nullable(),
            status: z.enum(VEHICLE_STATUSES)
          })
          .nullable(),
        driver: Contact,
        attendant: Contact
      })
      .nullable()
  })
);

export const myTransportResponses = { mine: z.array(MyTransport) };
