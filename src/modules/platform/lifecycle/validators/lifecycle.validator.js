import { z } from "../../../../common/validation/zod.js";
import { idParams, optionalText, text } from "../../../../common/validation/schemas.js";
import { schoolCode } from "../../schools/validators/school.validator.js";

const schoolParams = idParams("schoolId");

export const lifecycleValidators = {
  suspend: {
    params: schoolParams,
    /* For the platform's records (the school's users see the standard message) */
    body: z.object({ reason: text(500) })
  },
  school: { params: schoolParams },
  exportItem: { params: idParams("schoolId", "exportId") },
  requestDeletion: {
    params: schoolParams,
    body: z
      .object({
        /* The school's code, typed by the operator */
        confirmCode: z.string().trim().min(1).max(20),
        reason: optionalText(500),
        /* Delete without an export made since the suspension */
        overrideExport: z.boolean().default(false),
        overrideReason: optionalText(500)
      })
      .refine(body => !body.overrideExport || Boolean(body.overrideReason), {
        message: "is required when deleting without an export",
        path: ["overrideReason"]
      })
  },
  recode: {
    params: schoolParams,
    body: z.object({ code: schoolCode(), confirmCode: z.string().trim().min(1).max(20) })
  }
};
