import env from "../../../../common/config/env.config.js";
import { createRouter } from "../../../../common/http/router.js";
import { ipKeyGenerator, strictRateLimit } from "../../../../common/http/security.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { authenticateSystemAdmin, sameSiteOnly } from "../../shared/middlewares/authenticateSystemAdmin.middleware.js";
import { systemAdminController as controller } from "../controllers/systemAdmin.controller.js";
import { normaliseEmail } from "../services/systemAdmin.service.js";
import { systemAdminValidators as rules } from "../validators/systemAdmin.validator.js";

const { rateLimitWindowMs: windowMs, rateLimitMax: limit } = env.auth;
const ip = req => ipKeyGenerator(req.ip ?? "");

/* Request limits per IP + email (normalised exactly as the validator does, so padding or
   capitals do not open a new bucket) and per IP. The account lockout that holds across IPs
   and instances is in the service (shared cache, per account). */
const loginRateLimit = [
  strictRateLimit({
    name: "platform-login-email",
    windowMs,
    limit,
    key: req => `system-admin:${ip(req)}:${normaliseEmail(req.body?.email)}`
  }),
  strictRateLimit({ name: "platform-login-ip", windowMs, limit: limit * 5, key: req => `system-admin:${ip(req)}` })
];
const codeRateLimit = strictRateLimit({
  name: "platform-code-ip",
  windowMs,
  limit: limit * 5,
  key: req => `system-admin-code:${ip(req)}`
});

/* Public, no session: /api/v1/platform/auth/login (password), /login/verify (authenticator
   code or recovery code; sets the session cookie), /totp/enrolment (first code from a new
   app; sets the session cookie) */
export const publicSystemAdminRoutes = createRouter();
publicSystemAdminRoutes.post("/login", sameSiteOnly, ...loginRateLimit, validate(rules.login), controller.login);
publicSystemAdminRoutes.post("/login/verify", sameSiteOnly, codeRateLimit, validate(rules.verify), controller.verify);
publicSystemAdminRoutes.post("/totp/enrolment", sameSiteOnly, codeRateLimit, validate(rules.enrol), controller.enrol);

/* Signed in: /api/v1/platform/auth/me, /logout, /recovery-codes */
export const systemAdminRoutes = createRouter();
systemAdminRoutes.get("/me", authenticateSystemAdmin, controller.me);
systemAdminRoutes.post("/logout", authenticateSystemAdmin, controller.logout);
systemAdminRoutes.post(
  "/recovery-codes",
  authenticateSystemAdmin,
  codeRateLimit,
  validate(rules.recoveryCodes),
  controller.recoveryCodes
);
