import { z } from "../../../../common/validation/zod.js";
import { listQuery } from "../../../../common/validation/schemas.js";

export const platformAuditValidators = {
  list: {
    query: listQuery({
      schoolId: z.uuid().optional(),
      systemAdminId: z.uuid().optional(),
      /* An action ("school.suspend") or a family of them ("school.", "auth.") */
      action: z
        .string()
        .trim()
        .regex(/^[a-z0-9.-]{2,60}$/, "must be an action such as school.suspend, or a prefix such as school.")
        .optional(),
      outcome: z.enum(["SUCCESS", "FAILURE"]).optional(),
      from: z.coerce.date().optional(),
      to: z.coerce.date().optional()
    })
  }
};
