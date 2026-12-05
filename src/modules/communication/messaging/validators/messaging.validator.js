import { z } from "../../../../common/validation/zod.js";
import { email, optionalText } from "../../../../common/validation/schemas.js";
import { OUTBOUND_CHANNELS } from "../../shared/constants/communication.constants.js";
import {
  ROUTABLE_TYPES,
  TEMPLATE_CHANNELS,
  TEMPLATE_KEYS,
  VARIABLE_MAX
} from "../../shared/constants/messageTemplates.js";

/* "" or null clears a value */
const clearable = schema =>
  z.preprocess(v => (typeof v === "string" && !v.trim() ? null : v), schema.nullable().optional());
const dltId = () =>
  z
    .string()
    .trim()
    .regex(/^\d{10,25}$/, "must be the DLT id (digits)");

export const messagingValidators = {
  updateSettings: {
    body: z
      .object({
        sms: z
          .object({
            ownSender: z.boolean().optional(),
            /* The DLT header: 6 letters for service and transactional messages */
            senderId: clearable(
              z
                .string()
                .trim()
                .toUpperCase()
                .regex(/^[A-Z0-9]{3,11}$/, "must be the registered header (usually 6 letters)")
            ),
            entityId: clearable(dltId()),
            schoolName: clearable(z.string().trim().min(2).max(VARIABLE_MAX))
          })
          .strict()
          .optional(),
        whatsapp: z
          .object({
            ownNumber: z.boolean().optional(),
            phoneNumberId: clearable(
              z
                .string()
                .trim()
                .regex(/^\d{5,25}$/, "must be the phone number id (digits)")
            ),
            /* Write-only: never returned */
            accessToken: clearable(z.string().trim().min(20).max(1000))
          })
          .strict()
          .optional(),
        email: z
          .object({
            fromName: clearable(z.string().trim().min(2).max(80)),
            replyTo: clearable(email())
          })
          .strict()
          .optional(),
        /* { <type>: [channels in order] }; [] removes a type's order */
        routes: z
          .partialRecord(
            z.enum(ROUTABLE_TYPES),
            z
              .array(z.enum(OUTBOUND_CHANNELS))
              .max(OUTBOUND_CHANNELS.length)
              .refine(list => new Set(list).size === list.length, "lists a channel twice")
          )
          .optional()
      })
      .strict()
      .refine(body => Object.keys(body).length > 0, "must include at least one setting")
  },
  template: {
    params: z.object({ channel: z.enum(TEMPLATE_CHANNELS), templateKey: z.enum(TEMPLATE_KEYS) })
  },
  saveTemplate: {
    params: z.object({ channel: z.enum(TEMPLATE_CHANNELS), templateKey: z.enum(TEMPLATE_KEYS) }),
    body: z
      .object({
        dltTemplateId: clearable(dltId()),
        providerTemplateId: clearable(z.string().trim().min(1).max(100)),
        whatsappName: clearable(
          z
            .string()
            .trim()
            .regex(/^[a-z0-9_]{1,512}$/, "must be the template's name (a-z, 0-9, _)")
        ),
        whatsappLanguage: clearable(
          z
            .string()
            .trim()
            .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "must be a language code such as en or hi")
        ),
        note: optionalText(200)
      })
      .strict()
  },
  usage: { query: z.object({ months: z.coerce.number().int().min(1).max(24).default(6) }) }
};
