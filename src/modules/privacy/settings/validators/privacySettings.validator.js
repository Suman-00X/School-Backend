import { z } from "../../../../common/validation/zod.js";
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
      requireAdmissionConsent: z.boolean().optional()
    })
  }
};
