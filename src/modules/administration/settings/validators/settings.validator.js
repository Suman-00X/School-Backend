import { z } from "../../../../common/validation/zod.js";
import { email, optionalText, patchBody, phone, text } from "../../../../common/validation/schemas.js";
import { isTimeZone } from "../../../../common/tenancy/tenant.service.js";
import { NUMBER_GROUPINGS, TIME_FORMATS } from "../../../../common/utils/format.util.js";

export const settingsValidators = {
  update: {
    body: patchBody(
      z.object({
        name: text(150),
        address: optionalText(500),
        contactEmail: email(),
        contactPhone: phone(),
        description: optionalText(),
        timezone: z.string().refine(isTimeZone, "must be an IANA time zone such as Asia/Kolkata"),
        currency: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z]{3}$/, "must be an ISO 4217 code such as INR"),
        country: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z]{2}$/, "must be an ISO 3166 code such as IN"),
        /* How times and amounts read everywhere (D-90): 2:30 PM or 14:30; ₹1,74,840.64 or ₹174,840.64 */
        timeFormat: z.enum(TIME_FORMATS),
        numberGrouping: z.enum(NUMBER_GROUPINGS)
      })
    )
  }
};
