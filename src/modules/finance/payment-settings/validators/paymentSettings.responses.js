import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";

/* What /api/v1/finance/payment-settings answers (AUD-174): the school's online payment
   account. Secrets are shown as their last 4 characters only ("****f9Qa"); the fields after
   `simulated` are there once keys are saved (configured) */
export const PaymentSettings = named(
  "PaymentSettings",
  z.object({
    configured: z.boolean(),
    provider: z.string(),
    /* Where the school points the gateway's webhook */
    webhookUrl: z.string(),
    /* The test gateway: no money moves */
    simulated: z.boolean(),
    mode: z.enum(["test", "live"]).optional(),
    keyId: z.string().optional(),
    keySecret: z.string().nullable().optional(),
    webhookSecret: z.string().nullable().optional(),
    /* The last successful connection test */
    verifiedAt: wire.dateTime().nullable().optional(),
    configuredBy: wire.id().nullable().optional(),
    configuredByName: z.string().nullable().optional(),
    updatedAt: wire.dateTime().optional()
  })
);

export const paymentSettingsResponses = { one: PaymentSettings };
