import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import { PRORATA_RULES } from "../../shared/constants/finance.constants.js";

/* What /api/v1/finance/settings answers (AUD-174). today and earliestPaymentDate: the dates a
   counter payment may carry now, at the school; updatedBy null while on the defaults */
export const FinanceSettings = named(
  "FinanceSettings",
  z.object({
    /* Refunds above it need a second person's approval (0: every refund does) */
    refundApprovalLimit: wire.money(),
    paymentBackdateDays: z.number().int(),
    prorataRule: z.enum(PRORATA_RULES),
    today: wire.date(),
    earliestPaymentDate: wire.date(),
    updatedBy: wire.id().nullable(),
    updatedAt: wire.dateTime().nullable(),
    updatedByName: z.string().nullable()
  })
);

export const financeSettingsResponses = { one: FinanceSettings };
