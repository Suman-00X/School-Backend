import { z } from "../../../../common/validation/zod.js";
import { idParams } from "../../../../common/validation/schemas.js";
import { schoolCode } from "../../shared/validators/password.validator.js";
import { username } from "../../../users/shared/index.js";

export const sessionValidators = {
  login: {
    body: z
      .object({
        /* Email, or the school-issued username of an account without one (AUD-013) */
        email: z.email().max(254).optional(),
        username: username().optional(),
        /* Not the policy here: an old password that predates the policy must still sign in */
        password: z.string().min(1).max(128),
        /* The school chosen after a "chooseSchool" answer; without it the schools are found by email */
        schoolId: z.uuid().optional(),
        /* Older clients: the school code instead of schoolId */
        schoolCode: schoolCode().optional()
      })
      .refine(body => !(body.schoolId && body.schoolCode), {
        message: "cannot be combined with schoolCode",
        path: ["schoolId"]
      })
      .refine(body => Boolean(body.email) !== Boolean(body.username), {
        message: "is required (or username, not both)",
        path: ["email"]
      })
  },
  /* Without refreshToken the web app's cookie is used (X-Session-Cookie: 1) */
  refresh: { body: z.object({ refreshToken: z.string().min(10).max(200).optional() }) },
  revoke: { params: idParams("sessionId") }
};
