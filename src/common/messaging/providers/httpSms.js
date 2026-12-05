import env from "../../config/env.config.js";
import { callProvider, permanentFailure, PROVIDER_STATUSES } from "./http.util.js";

/* Generic HTTP SMS driver, for a gateway reached through your own small adapter:
     POST SMS_HTTP_URL  Authorization: Bearer SMS_API_KEY
     { to, text, senderId, entityId, templateId, providerTemplateId, variables: { name: value } }
     -> 2xx { id } (the provider's message id; optional), or { success: false, error } to refuse
   Delivery reports: POST /api/v1/public/messaging/sms/http/reports with
   X-Signature: sha256=<HMAC-SHA256 of the raw body with SMS_WEBHOOK_SECRET>, body
   { id, status: QUEUED|SENT|DELIVERED|FAILED, error? } or a list of them. */
export const httpSms = {
  name: "http",

  send: async ({ to, text, senderId, entityId, dltTemplateId, providerTemplateId, variables }) => {
    if (!env.sms.httpUrl) throw permanentFailure("SMS_DRIVER=http requires SMS_HTTP_URL");
    const { status, ok, body } = await callProvider(env.sms.httpUrl, {
      headers: { authorization: `Bearer ${env.sms.apiKey ?? ""}` },
      body: {
        to,
        text,
        senderId,
        entityId,
        templateId: dltTemplateId,
        providerTemplateId: providerTemplateId ?? null,
        variables: Object.fromEntries(variables.map(({ name, value }) => [name, value]))
      }
    });
    if (ok && body?.success !== false && !body?.error) {
      return { provider: "http", providerMessageId: body?.id ? String(body.id) : null, status: "QUEUED" };
    }
    const reason = body?.error?.message ?? body?.error ?? body?.message ?? `HTTP ${status}`;
    if (status >= 500) throw new Error(`SMS gateway responded ${status}: ${reason}`);
    throw permanentFailure(`The SMS gateway refused the message: ${reason}`);
  },

  parseReports: body =>
    (Array.isArray(body) ? body : [body])
      .filter(item => item?.id && PROVIDER_STATUSES.includes(String(item.status).toUpperCase()))
      .map(item => ({
        providerMessageId: String(item.id),
        status: String(item.status).toUpperCase(),
        error: item.error ? String(item.error) : null
      }))
};
