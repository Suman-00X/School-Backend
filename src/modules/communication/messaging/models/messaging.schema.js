import { sql } from "drizzle-orm";
import { boolean, jsonb, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/user.schema.js";
import { TEMPLATE_CHANNELS } from "../../shared/constants/messageTemplates.js";

export const messageTemplateChannel = pgEnum("message_template_channel", TEMPLATE_CHANNELS);

/* A school's sender settings (AUD-033), one row (created on first change; until then the
   platform's sender is used for everything).
   - SMS: the school's own DLT registration (principal entity id + header) when smsOwnSender;
     its template ids are then in message_templates. smsSchoolName: the school's name as SMS
     templates carry it (a DLT variable holds at most 30 characters).
   - WhatsApp: the school's own WhatsApp Business number when whatsappOwnNumber (access token
     encrypted, never returned).
   - Email: the name and reply-to address on the platform's sending address.
   - routes: { <notification type>: [channels in order] }: try each until one is delivered. */
export const messagingSettings = pgTable(
  "messaging_settings",
  {
    ...baseColumns(),
    smsOwnSender: boolean("sms_own_sender").notNull().default(false),
    smsSenderId: text("sms_sender_id"),
    smsEntityId: text("sms_entity_id"),
    smsSchoolName: text("sms_school_name"),
    whatsappOwnNumber: boolean("whatsapp_own_number").notNull().default(false),
    whatsappPhoneNumberId: text("whatsapp_phone_number_id"),
    whatsappAccessToken: text("whatsapp_access_token"),
    emailFromName: text("email_from_name"),
    emailReplyTo: text("email_reply_to"),
    routes: jsonb("routes")
      .notNull()
      .default(sql`'{}'::jsonb`),
    updatedBy: uuid("updated_by").references(() => users.id)
  },
  t => [uniqueIndex("messaging_settings_tenant_uq").on(t.tenantId)]
);

/* The school's registration of one catalogue template (shared/constants/messageTemplates.js)
   on one channel: SMS -> the DLT template id (and the gateway's own template id, e.g. MSG91);
   WhatsApp -> the approved template's name and language. Only used with the school's own
   sender; with the platform's, the platform's registrations apply. */
export const messageTemplates = pgTable(
  "message_templates",
  {
    ...baseColumns(),
    channel: messageTemplateChannel("channel").notNull(),
    templateKey: text("template_key").notNull(),
    dltTemplateId: text("dlt_template_id"),
    providerTemplateId: text("provider_template_id"),
    whatsappName: text("whatsapp_name"),
    whatsappLanguage: text("whatsapp_language"),
    updatedBy: uuid("updated_by").references(() => users.id)
  },
  t => [uniqueIndex("message_templates_tenant_channel_key_uq").on(t.tenantId, t.channel, t.templateKey)]
);
