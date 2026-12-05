import { z } from "../../../../common/validation/zod.js";
import { indianMobile } from "../../../../common/messaging/phone.js";

/* An Indian mobile number, written any usual way -> "+91XXXXXXXXXX" */
export const mobileNumber = () =>
  z
    .string()
    .trim()
    .max(20)
    .transform((value, ctx) => {
      const e164 = indianMobile(value);
      if (!e164) {
        ctx.addIssue({ code: "custom", message: "must be an Indian mobile number (10 digits, starting with 6-9)" });
        return z.NEVER;
      }
      return e164;
    });

export const otpValidators = {
  request: { body: z.object({ phone: mobileNumber() }) },
  verify: {
    body: z
      .object({
        phone: mobileNumber(),
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/, "must be the 6-digit code from the SMS"),
        /* After a "chooseAccount" answer: the account picked */
        schoolId: z.uuid().optional(),
        userId: z.uuid().optional()
      })
      .refine(body => Boolean(body.schoolId) === Boolean(body.userId), {
        path: ["userId"],
        message: "and schoolId go together"
      })
  }
};
