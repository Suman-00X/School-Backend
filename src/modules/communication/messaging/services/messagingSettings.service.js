import env from "../../../../common/config/env.config.js";
import { db, transaction } from "../../../../common/database/postgres.js";
import { scoped } from "../../../../common/database/repository.js";
import { decryptField, encryptField } from "../../../../common/crypto/fieldEncryption.js";
import { unprocessable } from "../../../../common/http/errors.js";
import { getTenant } from "../../../../common/tenancy/tenant.service.js";
import { OUTBOUND_CHANNELS } from "../../shared/constants/communication.constants.js";
import { ROUTABLE_TYPES, VARIABLE_MAX } from "../../shared/constants/messageTemplates.js";
import { messagingSettings } from "../models/messaging.schema.js";
import { messagingSettingsRepository } from "../repositories/messaging.repository.js";

/* A school's sender settings (AUD-033). Read on every message: cached per school briefly,
   dropped on change (other API instances see a change within a minute). */
const CACHE_MS = 60 * 1000;
const cache = new Map();

const load = async tenantId => {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.row;
  /* The repository hides the access token: read the whole row here */
  const [row] = await db.select().from(messagingSettings).where(scoped(messagingSettings, tenantId)).limit(1);
  cache.set(tenantId, { row, at: Date.now() });
  return row;
};

const tokenOf = row => {
  if (!row?.whatsappAccessToken) return null;
  try {
    return decryptField(row.whatsappAccessToken);
  } catch {
    return null;
  }
};

/* The school's name as templates carry it: its own short name, else its name (cut to fit) */
const schoolNameOf = async (tenantId, row) => {
  if (row?.smsSchoolName) return row.smsSchoolName;
  const name = (await getTenant(tenantId))?.name ?? "School";
  return name.length > VARIABLE_MAX ? name.slice(0, VARIABLE_MAX) : name;
};

const view = async (tenantId, row) => ({
  sms: {
    driver: env.sms.driver,
    ownSender: row?.smsOwnSender ?? false,
    senderId: row?.smsSenderId ?? null,
    entityId: row?.smsEntityId ?? null,
    schoolName: row?.smsSchoolName ?? null,
    /* What templates say when no short name is set */
    effectiveSchoolName: await schoolNameOf(tenantId, row),
    platform: { senderId: env.sms.senderId ?? null, entityId: env.sms.entityId ?? null }
  },
  whatsapp: {
    driver: env.whatsapp.driver,
    ownNumber: row?.whatsappOwnNumber ?? false,
    phoneNumberId: row?.whatsappPhoneNumberId ?? null,
    accessTokenSet: Boolean(row?.whatsappAccessToken),
    platform: { phoneNumberId: env.whatsapp.phoneNumberId ?? null }
  },
  email: {
    driver: env.email.driver,
    fromName: row?.emailFromName ?? null,
    replyTo: row?.emailReplyTo ?? null,
    platformFrom: env.email.from
  },
  routes: row?.routes ?? {},
  routableTypes: ROUTABLE_TYPES,
  channels: OUTBOUND_CHANNELS,
  updatedAt: row?.updatedAt ?? null,
  updatedBy: row?.updatedBy ?? null
});

/* "School <no-reply@x>" + "Green Valley School" -> "Green Valley School <no-reply@x>" */
const fromWithName = name => {
  if (!name) return undefined;
  const address = /<([^>]+)>/.exec(env.email.from)?.[1] ?? env.email.from;
  return `"${name.replace(/["\\]/g, "")}" <${address}>`;
};

export const messagingSettingsService = {
  get: async ctx => view(ctx.tenantId, await load(ctx.tenantId)),

  update: async (ctx, { sms = {}, whatsapp = {}, email = {}, routes }) => {
    const before = await load(ctx.tenantId);
    const changes = {
      ...(sms.ownSender !== undefined && { smsOwnSender: sms.ownSender }),
      ...(sms.senderId !== undefined && { smsSenderId: sms.senderId }),
      ...(sms.entityId !== undefined && { smsEntityId: sms.entityId }),
      ...(sms.schoolName !== undefined && { smsSchoolName: sms.schoolName }),
      ...(whatsapp.ownNumber !== undefined && { whatsappOwnNumber: whatsapp.ownNumber }),
      ...(whatsapp.phoneNumberId !== undefined && { whatsappPhoneNumberId: whatsapp.phoneNumberId }),
      ...(whatsapp.accessToken !== undefined && {
        whatsappAccessToken: whatsapp.accessToken ? encryptField(whatsapp.accessToken) : null
      }),
      ...(email.fromName !== undefined && { emailFromName: email.fromName }),
      ...(email.replyTo !== undefined && { emailReplyTo: email.replyTo }),
      ...(routes !== undefined && { routes: { ...(before?.routes ?? {}), ...routes } }),
      updatedBy: ctx.userId
    };
    if (changes.routes)
      for (const [type, order] of Object.entries(changes.routes)) if (!order?.length) delete changes.routes[type];
    const merged = { ...(before ?? {}), ...changes };
    if (merged.smsOwnSender && !(merged.smsSenderId && merged.smsEntityId)) {
      throw unprocessable("The school's own SMS sender needs its sender id (header) and its DLT principal entity id");
    }
    if (merged.whatsappOwnNumber && !(merged.whatsappPhoneNumberId && merged.whatsappAccessToken)) {
      throw unprocessable("The school's own WhatsApp number needs its phone number id and an access token");
    }
    await transaction(tx =>
      before
        ? messagingSettingsRepository.update(ctx.tenantId, before.id, changes, { dbc: tx })
        : messagingSettingsRepository.create(ctx.tenantId, changes, { dbc: tx })
    );
    cache.delete(ctx.tenantId);
    return view(ctx.tenantId, await load(ctx.tenantId));
  },

  /* For the dispatcher: who sends for this school on every channel */
  profile: async tenantId => {
    const row = await load(tenantId);
    const smsOwn = Boolean(row?.smsOwnSender);
    const waOwn = Boolean(row?.whatsappOwnNumber);
    return {
      schoolName: await schoolNameOf(tenantId, row),
      sms: smsOwn
        ? { own: true, senderId: row.smsSenderId, entityId: row.smsEntityId }
        : { own: false, senderId: env.sms.senderId ?? null, entityId: env.sms.entityId ?? null },
      whatsapp: waOwn
        ? { own: true, phoneNumberId: row.whatsappPhoneNumberId, accessToken: tokenOf(row) }
        : {
            own: false,
            phoneNumberId: env.whatsapp.phoneNumberId ?? null,
            accessToken: env.whatsapp.accessToken ?? null
          },
      email: { from: fromWithName(row?.emailFromName), replyTo: row?.emailReplyTo ?? undefined },
      routes: row?.routes ?? {}
    };
  },

  /* For tests and the settings change of another instance */
  forget: tenantId => cache.delete(tenantId)
};
