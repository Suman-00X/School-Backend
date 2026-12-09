import { plural } from "../../../../common/utils/format.util.js";
/* System admins (the people who own the platform) sign in to the admin console with a
   session cookie: httpOnly (page scripts cannot read it), SameSite=Strict, sent only to
   /api/v1/platform. It lasts at most a working day (PLATFORM_SESSION_HOURS, 8) and ends after
   PLATFORM_SESSION_IDLE_MINUTES (30) without a request; signing out ends every session of
   that admin (utils/systemAdminSession.util.js). */

export const SESSION_COOKIE = "system_admin_session";

export const SESSION_COOKIE_PATH = "/api/v1/platform";

export const SESSION_TOKEN_TYPE = "platform";

export const BAD_CREDENTIALS = "The email or password is incorrect";

export const SESSION_ENDED = "Your session has ended. Please sign in again.";

/* Password, then an authenticator code (TOTP): the step between them is a signed challenge
   that lasts a few minutes */
export const CHALLENGE_TOKEN_TYPE = "platform-challenge";

export const CHALLENGE_MINUTES = 5;

export const BAD_CODE = "That code is not right. Enter the current code from your authenticator app.";

export const LOCKED = minutes =>
  `Too many attempts. This account is locked for ${plural(minutes, "minute")}. Try again later.`;
