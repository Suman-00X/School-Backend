import { createHmac } from "node:crypto";
import env from "../../../../common/config/env.config.js";
import { safeEqual } from "../../../../common/crypto/integrity.js";
import { logger } from "../../../../common/logging/logger.js";
import { smsProviders } from "../../../../common/messaging/sms.js";
import { metaWhatsApp } from "../../../../common/messaging/providers/metaWhatsApp.js";
import { runInTenant } from "../../../../common/tenancy/context.js";
import { notificationService } from "../../notifications/index.js";
import { platformMessagingRepository } from "../repositories/platformMessaging.repository.js";

/* Delivery reports from the providers (AUD-033). A webhook names no school: the provider's
   message id finds the receipt kept when the message was sent, and through it the school's
   notification. Each provider proves the report is genuine its own way:
   - MSG91: the shared token MSG91_WEBHOOK_TOKEN (X-Webhook-Token header or ?token=)
   - http (your own adapter): X-Signature: sha256=HMAC-SHA256(SMS_WEBHOOK_SECRET, raw body)
   - Meta (WhatsApp): X-Hub-Signature-256: sha256=HMAC-SHA256(WHATSAPP_APP_SECRET, raw body)
   An unverified report is refused (401) and changes nothing. */

const hmacHex = (secret, raw) =>
  createHmac("sha256", secret)
    .update(raw ?? Buffer.alloc(0))
    .digest("hex");
const signatureOk = (secret, raw, header) =>
  Boolean(secret && raw && header) && safeEqual(`sha256=${hmacHex(secret, raw)}`, String(header).trim());

export const providerReportsService = {
  verify: {
    msg91: ({ token }) => Boolean(env.sms.msg91.webhookToken && token) && safeEqual(env.sms.msg91.webhookToken, token),
    http: ({ rawBody, signature }) => signatureOk(env.sms.webhookSecret, rawBody, signature),
    meta: ({ rawBody, signature }) => signatureOk(env.whatsapp.appSecret, rawBody, signature)
  },

  /* Meta's subscription check: echo the challenge when the verify token matches */
  metaChallenge: ({ mode, token, challenge }) =>
    mode === "subscribe" && env.whatsapp.verifyToken && token && safeEqual(env.whatsapp.verifyToken, token)
      ? String(challenge ?? "")
      : null,

  /* A verified body -> { received, applied } */
  apply: async (provider, body) => {
    const parser = provider === "meta" ? metaWhatsApp : smsProviders[provider];
    const reports = parser.parseReports(body);
    let applied = 0;
    for (const report of reports) {
      const receipt = await platformMessagingRepository.applyReport(
        provider,
        report.providerMessageId,
        report.status,
        report.error
      );
      if (!receipt) continue;
      applied += 1;
      if (receipt.refType !== "NOTIFICATION" || !receipt.refId) continue;
      try {
        await runInTenant(receipt.tenantId, () =>
          notificationService.applyProviderStatus({
            tenantId: receipt.tenantId,
            notificationId: receipt.refId,
            channel: receipt.channel,
            status: report.status,
            error: report.error
          })
        );
      } catch (error) {
        /* One school that cannot answer never loses the others' reports */
        logger.error({ err: error, tenantId: receipt.tenantId }, "Delivery report not applied to its notification");
      }
    }
    return { received: reports.length, applied };
  }
};
