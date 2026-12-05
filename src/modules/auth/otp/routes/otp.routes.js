import { createRouter } from "../../../../common/http/router.js";
import { documented } from "../../../../common/openapi/openapi.js";
import { loginRateLimit, otpRequestRateLimit } from "../../shared/middlewares/authRateLimit.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { otpController as controller } from "../controllers/otp.controller.js";
import { otpValidators as rules } from "../validators/otp.validator.js";

/* Public, no token: /api/v1/auth/otp-requests, /api/v1/auth/otp-sessions */
export const publicOtpRoutes = createRouter();
publicOtpRoutes.post(
  "/otp-requests",
  documented({
    summary: "Ask for a sign-in code by SMS",
    description:
      "Families (students, parents) whose account has this Indian mobile number get a 6-digit code by SMS. " +
      "Always 202, whether or not the number is known.",
    responses: {
      202: { description: "Accepted (the same answer either way)" },
      429: { description: "Too many requests" }
    }
  }),
  ...otpRequestRateLimit,
  validate(rules.request),
  controller.request
);
publicOtpRoutes.post(
  "/otp-sessions",
  documented({
    summary: "Sign in with the code from the SMS",
    description:
      "Right code, one account: 201 with tokens (as /auth/login). Several accounts use the number: 200 " +
      "{ chooseAccount: true, accounts: [{ schoolId, schoolName, schoolCode, logoUrl, userId, firstName, lastName, role }] } " +
      "and no session; send the code again with schoolId and userId. 401 wrong or expired code; 429 locked.",
    responses: {
      200: { description: "Choose an account (no session yet)" },
      201: { description: "Signed in" },
      401: { description: "Wrong or expired code" },
      429: { description: "Too many wrong codes" }
    }
  }),
  ...loginRateLimit,
  validate(rules.verify),
  controller.verify
);
