import { and, eq } from "drizzle-orm";
import env from "../../../../common/config/env.config.js";
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { MESSAGE_TEMPLATES, TEMPLATE_KEYS, registeredBody } from "../../shared/constants/messageTemplates.js";
import { messageTemplates } from "../models/messaging.schema.js";
import { messageTemplateRepository } from "../repositories/messaging.repository.js";
import { messagingSettingsService } from "./messagingSettings.service.js";

/* Template registrations (AUD-033). With the school's own sender, the school's rows count;
   with the platform's, the platform's (env SMS_TEMPLATE_<KEY>=<DLT id>[:<provider id>],
   WHATSAPP_TEMPLATE_<KEY>=<name>[:<language>]). A message whose template is not registered
   for the sender in use is refused. */

const platformRegistration = (channel, key) => {
  const raw = (channel === "SMS" ? env.sms.templates : env.whatsapp.templates)?.[key];
  if (!raw) return null;
  const [first, second] = String(raw).split(":");
  return channel === "SMS"
    ? { dltTemplateId: first || null, providerTemplateId: second || null }
    : { whatsappName: first || null, whatsappLanguage: second || "en" };
};

const isRegistered = (channel, registration) =>
  Boolean(channel === "SMS" ? registration?.dltTemplateId : registration?.whatsappName);

const schoolRows = async tenantId =>
  new Map(
    (await messageTemplateRepository.findMany(tenantId, { limit: 1000 })).map(row => [
      `${row.channel}:${row.templateKey}`,
      row
    ])
  );

const pick = row =>
  row && {
    dltTemplateId: row.dltTemplateId ?? null,
    providerTemplateId: row.providerTemplateId ?? null,
    whatsappName: row.whatsappName ?? null,
    whatsappLanguage: row.whatsappLanguage ?? null
  };

export const messageTemplatesService = {
  /* Every catalogue template on every channel it may use, with the registration in force */
  list: async ctx => {
    const profile = await messagingSettingsService.profile(ctx.tenantId);
    const rows = await schoolRows(ctx.tenantId);
    return TEMPLATE_KEYS.flatMap(key =>
      MESSAGE_TEMPLATES[key].channels.map(channel => {
        const own = channel === "SMS" ? profile.sms.own : profile.whatsapp.own;
        const school = pick(rows.get(`${channel}:${key}`));
        const platform = platformRegistration(channel, key);
        const inForce = own ? school : platform;
        return {
          key,
          channel,
          label: MESSAGE_TEMPLATES[key].label,
          usedFor: MESSAGE_TEMPLATES[key].usedFor,
          /* Register exactly this text */
          body: registeredBody(key, channel),
          variables: MESSAGE_TEMPLATES[key].variables,
          source: own ? "SCHOOL" : "PLATFORM",
          registered: isRegistered(channel, inForce),
          school: school ?? null,
          platform: platform ?? null
        };
      })
    );
  },

  /* The school's registration of a template on a channel */
  save: async (ctx, channel, key, data) => {
    if (!MESSAGE_TEMPLATES[key]?.channels.includes(channel)) {
      throw notFound(`Template ${key} on ${channel}`);
    }
    if (channel === "SMS" && (data.whatsappName || data.whatsappLanguage)) {
      throw unprocessable("An SMS template takes dltTemplateId and providerTemplateId");
    }
    if (channel === "WHATSAPP" && (data.dltTemplateId || data.providerTemplateId)) {
      throw unprocessable("A WhatsApp template takes whatsappName and whatsappLanguage");
    }
    const existing = await messageTemplateRepository.findOne(ctx.tenantId, [
      eq(messageTemplates.channel, channel),
      eq(messageTemplates.templateKey, key)
    ]);
    const values = { ...data, updatedBy: ctx.userId };
    if (existing) await messageTemplateRepository.update(ctx.tenantId, existing.id, values);
    else await messageTemplateRepository.create(ctx.tenantId, { channel, templateKey: key, ...values });
    return (await messageTemplatesService.list(ctx)).find(t => t.key === key && t.channel === channel);
  },

  remove: async (ctx, channel, key) => {
    const existing = await messageTemplateRepository.findOne(ctx.tenantId, [
      and(eq(messageTemplates.channel, channel), eq(messageTemplates.templateKey, key))
    ]);
    /* The row stays (one per template), emptied: the platform's or no registration applies */
    if (!existing) throw notFound(`The school's registration of ${key} on ${channel}`);
    await messageTemplateRepository.update(ctx.tenantId, existing.id, {
      dltTemplateId: null,
      providerTemplateId: null,
      whatsappName: null,
      whatsappLanguage: null,
      updatedBy: ctx.userId
    });
  },

  /* For the dispatcher: the registration in force for this sender, or null */
  registration: async (tenantId, channel, key, profile) => {
    if (!MESSAGE_TEMPLATES[key]?.channels.includes(channel)) return null;
    const own = channel === "SMS" ? profile.sms.own : profile.whatsapp.own;
    const registration = own
      ? pick(
          await messageTemplateRepository.findOne(tenantId, [
            eq(messageTemplates.channel, channel),
            eq(messageTemplates.templateKey, key)
          ])
        )
      : platformRegistration(channel, key);
    return isRegistered(channel, registration) ? registration : null;
  }
};
