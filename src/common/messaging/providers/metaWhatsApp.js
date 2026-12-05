import env from "../../config/env.config.js";
import { withoutPlus } from "../phone.js";
import { callProvider, permanentFailure } from "./http.util.js";

/* WhatsApp Business Cloud API (Meta), template messages:
     POST {WHATSAPP_GRAPH_URL}/{WHATSAPP_API_VERSION}/{phone number id}/messages
     Authorization: Bearer <access token>
     { messaging_product: "whatsapp", to: "91XXXXXXXXXX", type: "template",
       template: { name, language: { code }, components: [{ type: "body", parameters: [{ type: "text", text }] }] } }
     -> 200 { messages: [{ id: "wamid…" }] } | 4xx { error: { message, code } }
   Only templates approved in WhatsApp Manager can start a conversation; their body
   parameters {{1}}, {{2}}… are the catalogue's variables in order.
   Status webhooks: GET (verification: hub.verify_token = WHATSAPP_WEBHOOK_VERIFY_TOKEN) and
   POST signed X-Hub-Signature-256 = sha256=HMAC(WHATSAPP_APP_SECRET, raw body). */
export const metaWhatsApp = {
  name: "meta",

  send: async ({ to, phoneNumberId, accessToken, templateName, language, variables }) => {
    if (!phoneNumberId || !accessToken) {
      throw permanentFailure("WhatsApp needs a phone number id and an access token (school or platform settings)");
    }
    const { graphUrl, apiVersion } = env.whatsapp;
    const { status, ok, body } = await callProvider(
      `${graphUrl.replace(/\/$/, "")}/${apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        headers: { authorization: `Bearer ${accessToken}` },
        body: {
          messaging_product: "whatsapp",
          to: withoutPlus(to),
          type: "template",
          template: {
            name: templateName,
            language: { code: language },
            components: variables.length
              ? [{ type: "body", parameters: variables.map(({ value }) => ({ type: "text", text: String(value) })) }]
              : []
          }
        }
      }
    );
    const id = body?.messages?.[0]?.id;
    if (ok && id) return { provider: "meta", providerMessageId: String(id), status: "QUEUED" };
    const reason = body?.error?.message ?? `HTTP ${status}`;
    if (status >= 500 || status === 429) throw new Error(`WhatsApp responded ${status}: ${reason}`);
    throw permanentFailure(`WhatsApp refused the message: ${reason}`);
  },

  /* A status webhook body -> [{ providerMessageId, status, error? }] */
  parseReports: body => {
    const out = [];
    for (const entry of body?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        for (const item of change?.value?.statuses ?? []) {
          const status = { sent: "SENT", delivered: "DELIVERED", read: "DELIVERED", failed: "FAILED" }[item?.status];
          if (!item?.id || !status) continue;
          out.push({
            providerMessageId: String(item.id),
            status,
            error: status === "FAILED" ? (item.errors?.[0]?.title ?? item.errors?.[0]?.message ?? "failed") : null
          });
        }
      }
    }
    return out;
  }
};
