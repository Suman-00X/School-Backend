import { z } from "../../../../common/validation/zod.js";
import { email, optionalText } from "../../../../common/validation/schemas.js";
import { CONFIGURABLE_RETENTION_KEYS, RETENTION_CLASSES } from "../../shared/constants/privacy.constants.js";

/* Days per data class, within its bounds; null returns a class to its default */
const retention = z
  .object(
    Object.fromEntries(
      CONFIGURABLE_RETENTION_KEYS.map(key => {
        const { min, max } = RETENTION_CLASSES[key];
        return [key, z.number().int().min(min).max(max).nullable().optional()];
      })
    )
  )
  .strict();

export const privacySettingsValidators = {
  update: {
    body: z.object({
      retention: retention.optional(),
      governmentExportRequiresConsent: z.boolean().optional(),
      requireAdmissionConsent: z.boolean().optional(),
      /* A student signs in only once a parent gave the consent STUDENT_LOGIN (AUD-013) */
      studentLoginNeedsConsent: z.boolean().optional(),
      grievanceOfficer: z
        .object({
          name: optionalText(150),
          designation: optionalText(150),
          email: z.union([email(), z.literal(""), z.null()]).optional(),
          phone: optionalText(30),
          responseDays: z.number().int().min(1).max(90).optional()
        })
        .optional()
    })
  }
};
