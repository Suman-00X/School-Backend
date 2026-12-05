import { z } from "../../../../common/validation/zod.js";
import { username } from "../../../users/shared/validators/person.validator.js";
import { password } from "../../shared/validators/password.validator.js";

export const slipValidators = {
  issue: {
    body: z.object({
      userIds: z.array(z.uuid()).min(1).max(200),
      /* Replace the password of accounts that already have one (when the slip is used) */
      reissue: z.boolean().default(false)
    })
  },
  spend: {
    body: z.object({
      username: username(),
      code: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9]{4}[-\s]?[A-Za-z0-9]{4}$/, "must be the 8-character code on the slip"),
      password: password()
    })
  }
};
