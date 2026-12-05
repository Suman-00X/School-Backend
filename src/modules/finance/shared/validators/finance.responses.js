import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";

/* Shapes embedded in several finance answers (AUD-174) */

/* The student an invoice, payment or refund belongs to */
export const FinanceStudentBrief = named(
  "FinanceStudentBrief",
  z.object({
    id: wire.id(),
    studentCode: z.string(),
    admissionNumber: z.string(),
    user: wire.personName()
  })
);

/* A staff member who asked for, approved or rejected something */
export const FinanceActorBrief = named(
  "FinanceActorBrief",
  z.object({ id: wire.id(), firstName: z.string(), lastName: z.string(), role: z.string() })
);
