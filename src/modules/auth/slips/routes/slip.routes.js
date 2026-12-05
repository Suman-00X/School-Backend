import { createRouter } from "../../../../common/http/router.js";
import { documented } from "../../../../common/openapi/openapi.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { linkRateLimit, loginRateLimit } from "../../shared/middlewares/authRateLimit.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { slipController as controller } from "../controllers/slip.controller.js";
import { SLIP_PERMISSIONS as can } from "../permissions/slip.permissions.js";
import { slipValidators as rules } from "../validators/slip.validator.js";

/* Public, no token: /api/v1/auth/first-sign-in (spend a slip) */
export const publicSlipRoutes = createRouter();
publicSlipRoutes.post(
  "/first-sign-in",
  documented({
    summary: "First sign-in with a slip from the school office",
    description:
      "username + the one-time code printed on the slip + a new password: the password is set and the person " +
      "is signed in (201, as /auth/login). 422 for a wrong username or code or an expired slip.",
    responses: { 201: { description: "Password set and signed in" }, 422: { description: "Wrong or expired" } }
  }),
  linkRateLimit,
  ...loginRateLimit,
  validate(rules.spend),
  controller.spend
);

/* Signed in: /api/v1/auth/sign-in-slips (the office issues slips) */
export const slipRoutes = createRouter();
slipRoutes.post("/sign-in-slips", authorize(can.issue), validate(rules.issue), controller.issue);
