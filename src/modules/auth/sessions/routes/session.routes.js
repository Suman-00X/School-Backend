import { createRouter } from "../../../../common/http/router.js";
import { documented } from "../../../../common/openapi/openapi.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { loginRateLimit, refreshRateLimit } from "../../shared/middlewares/authRateLimit.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { sessionController as controller } from "../controllers/session.controller.js";
import { SESSION_PERMISSIONS as can } from "../permissions/session.permissions.js";
import { sessionValidators as rules } from "../validators/session.validator.js";

/* Public, no token: /api/v1/auth/login, /api/v1/auth/refresh (POST: new tokens, DELETE: sign out by cookie) */
export const publicSessionRoutes = createRouter();
publicSessionRoutes.post(
  "/login",
  documented({
    summary: "Sign in with email and password",
    description:
      "The school is found from the email. Password right in one school: 201 with tokens. Right in several: 200 " +
      "{ chooseSchool: true, schools: [{ id, name, code, role, logoUrl }] } and no session; sign in again with " +
      "schoolId. schoolCode (older clients) or schoolId skips the search. 401 for every kind of wrong credential, " +
      "403 when the password was right only for disabled accounts, 429 when locked.",
    responses: {
      200: { description: "Choose a school to continue (no session yet)" },
      201: { description: "Signed in: accessToken, refreshToken, user, school" },
      429: { description: "Too many sign-in attempts" }
    }
  }),
  ...loginRateLimit,
  validate(rules.login),
  controller.login
);
publicSessionRoutes.post(
  "/refresh",
  documented({
    summary: "New tokens for a refresh token",
    description:
      "The refresh token rotates: the old one stops working, and presenting it again ends the session. API " +
      "clients send { refreshToken }. The web app sends X-Session-Cookie: 1 and no body: the token comes from " +
      "its httpOnly cookie (sent only to this path), and the new one goes back in the cookie, not the body. " +
      "A body token with the header moves the session into the cookie. 401 when the session has ended " +
      "(including after the role's inactivity limit, SESSION_IDLE_MINUTES_*).",
    responses: {
      200: { description: "accessToken, expiresIn, user, school, idleTimeoutMinutes (refreshToken unless cookie)" },
      401: { description: "The session has ended" },
      403: { description: "The cookie was sent without X-Session-Cookie: 1" }
    }
  }),
  refreshRateLimit,
  validate(rules.refresh),
  controller.refresh
);
publicSessionRoutes.delete(
  "/refresh",
  documented({
    summary: "Sign out with the web app's refresh cookie",
    description:
      "Ends the session the cookie names and clears the cookie (always 200). Needs X-Session-Cookie: 1 " +
      "when the cookie is sent. API clients sign out with POST /auth/logout and their access token.",
    responses: { 200: { description: "Signed out" }, 403: { description: "The cookie was sent without the header" } }
  }),
  refreshRateLimit,
  controller.logoutByCookie
);

/* Signed in: /api/v1/auth/logout, /api/v1/auth/sessions */
export const sessionRoutes = createRouter();
sessionRoutes.post("/logout", authorize(can.manageOwn), controller.logout);
sessionRoutes.get("/sessions", authorize(can.manageOwn), controller.list);
sessionRoutes.delete("/sessions/:sessionId", authorize(can.manageOwn), validate(rules.revoke), controller.revoke);
