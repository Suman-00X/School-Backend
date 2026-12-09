import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import { InvoiceDetail, StudentCreditEntry } from "../../invoices/validators/invoice.responses.js";

/* What /api/v1/finance/students/:studentId/credits and …/credit-application answer (AUD-174) */
export const StudentCredit = named(
  "StudentCredit",
  z.object({ studentId: wire.id(), balance: wire.money(), entries: z.array(StudentCreditEntry) })
);

/* Credit used on an invoice: how much, what is left, and the invoice after it */
export const CreditApplied = named(
  "CreditApplied",
  z.object({ applied: wire.money(), remainingCredit: wire.money(), invoice: InvoiceDetail })
);

export const creditResponses = { forStudent: StudentCredit, applied: CreditApplied };
