import { z } from "../../../../common/validation/zod.js";

const code = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "must be the 6-digit code from your authenticator app");

export const systemAdminValidators = {
  login: {
    body: z.object({
      email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
      password: z.string().min(1).max(128)
    })
  },

  /* A code from the app, or one recovery code */
  verify: {
    body: z
      .object({
        challenge: z.string().min(1).max(2000),
        code: code.optional(),
        recoveryCode: z.string().trim().min(1).max(40).optional()
      })
      .refine(body => Boolean(body.code) !== Boolean(body.recoveryCode), {
        message: "Send either code or recoveryCode",
        path: ["code"]
      })
  },

  enrol: { body: z.object({ challenge: z.string().min(1).max(2000), code }) },

  recoveryCodes: { body: z.object({ code }) }
};
