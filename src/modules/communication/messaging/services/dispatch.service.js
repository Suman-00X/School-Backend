import { email } from "../../../../common/messaging/email.js";
import { sms } from "../../../../common/messaging/sms.js";
import { whatsapp } from "../../../../common/messaging/whatsapp.js";
import { MESSAGE_TEMPLATES, renderTemplate } from "../../shared/constants/messageTemplates.js";
import { platformMessagingRepository } from "../repositories/platformMessaging.repository.js";
import { messageTemplatesService } from "./messageTemplates.service.js";
import { messageUsageService } from "./messageUsage.service.js";
import { messagingSettingsService } from "./messagingSettings.service.js";

/* Every SMS, WhatsApp message and notification email leaves through here (AUD-033):
   1. the sender in force (the school's own or the platform's) and, for SMS and WhatsApp, the
      template's registration for that sender; not registered -> refused (skipDelivery)
   2. the text from the fixed template body and the variables ({school} is filled here)
   3. counted against the school's monthly limit (refused past it)
   4. handed to the provider; its message id is kept so delivery reports find the record.
   -> { status: QUEUED | SENT, provider, providerMessageId, text }
   Errors: { skipDelivery } nothing was sent on purpose (with the reason); { permanent } the
   provider refused; anything else may be retried. */

const skip = (message, code) => Object.assign(new Error(message), { skipDelivery: true, code });

const CHANNEL_NAMES = { SMS: "SMS", WHATSAPP: "WhatsApp" };

/* Counted, sent, and released again if the provider did not take it */
const metered = async (tenantId, channel, exempt, send) => {
  const reservation = await messageUsageService.reserve(tenantId, channel, { exempt });
  try {
    return await send();
  } catch (error) {
    await messageUsageService.release(tenantId, channel, reservation);
    throw error;
  }
};

/* Why a template cannot be used on a channel, or null when it can (for refusing a staff
   message at once instead of skipping every delivery) */
const unavailable = async (tenantId, channel, templateKey) => {
  if (!MESSAGE_TEMPLATES[templateKey]?.channels.includes(channel)) {
    return `There is no ${CHANNEL_NAMES[channel]} template for this kind of message`;
  }
  const profile = await messagingSettingsService.profile(tenantId);
  if (channel === "SMS" && !(profile.sms.senderId && profile.sms.entityId)) {
    return "SMS has no DLT sender: set the sender id (header) and the principal entity id (Communication > Messaging, or the platform's SMS_SENDER_ID and SMS_DLT_ENTITY_ID)";
  }
  if (channel === "WHATSAPP" && !(profile.whatsapp.phoneNumberId && profile.whatsapp.accessToken)) {
    return "WhatsApp has no sending number: set the school's WhatsApp number or the platform's (WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN)";
  }
  const registration = await messageTemplatesService.registration(tenantId, channel, templateKey, profile);
  if (!registration) {
    return `The ${CHANNEL_NAMES[channel]} template "${MESSAGE_TEMPLATES[templateKey].label}" (${templateKey}) is not registered${
      channel === "SMS" ? " with a DLT template id" : " with an approved WhatsApp template"
    } for the ${profile[channel === "SMS" ? "sms" : "whatsapp"].own ? "school's own" : "platform's"} sender: add it under Communication > Messaging`;
  }
  return null;
};

export const dispatchService = {
  unavailable,

  /* { channel: SMS | WHATSAPP, to (E.164), templateKey, variables, ref: { type, id }, exempt } */
  send: async (ctx, { channel, to, templateKey, variables = {}, ref, exempt = false }) => {
    const { tenantId } = ctx;
    const reason = await unavailable(tenantId, channel, templateKey);
    if (reason) throw skip(reason, "TEMPLATE_NOT_REGISTERED");
    const profile = await messagingSettingsService.profile(tenantId);
    const registration = await messageTemplatesService.registration(tenantId, channel, templateKey, profile);
    const { text, variables: filled } = renderTemplate(templateKey, { ...variables, school: profile.schoolName });

    const result = await metered(tenantId, channel, exempt, () =>
      channel === "SMS"
        ? sms.send({
            to,
            text,
            templateKey,
            senderId: profile.sms.senderId,
            entityId: profile.sms.entityId,
            dltTemplateId: registration.dltTemplateId,
            providerTemplateId: registration.providerTemplateId,
            variables: filled
          })
        : whatsapp.send({
            to,
            text,
            templateKey,
            phoneNumberId: profile.whatsapp.phoneNumberId,
            accessToken: profile.whatsapp.accessToken,
            templateName: registration.whatsappName,
            language: registration.whatsappLanguage ?? "en",
            variables: filled
          })
    );
    if (result.providerMessageId) {
      await platformMessagingRepository.recordReceipt({
        provider: result.provider,
        providerMessageId: result.providerMessageId,
        tenantId,
        channel,
        templateKey,
        refType: ref?.type ?? "NOTIFICATION",
        refId: ref?.id ? String(ref.id) : null,
        status: result.status
      });
    }
    return { ...result, text };
  },

  /* A notification email, from the school's name (and reply-to) on the platform's address */
  sendEmail: async (ctx, { to, subject, text }) => {
    const profile = await messagingSettingsService.profile(ctx.tenantId);
    return metered(ctx.tenantId, "EMAIL", false, async () => {
      const sent = await email.send({
        to,
        subject,
        text,
        ...(profile.email.from && { from: profile.email.from }),
        ...(profile.email.replyTo && { replyTo: profile.email.replyTo })
      });
      if (sent?.logged) throw skip("EMAIL_DRIVER=console: written to the server log, not sent (development)");
      return { status: "SENT", provider: "email", providerMessageId: null };
    });
  }
};
