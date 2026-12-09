import { readCookie, sessionCookieOptions } from "../../../../common/http/cookies.js";
import { forbidden } from "../../../../common/http/errors.js";

/* The web app keeps its refresh token in an httpOnly cookie (AUD-044), never where page
   scripts can read it; the access token lives in the page's memory only.

   - A browser asks for the cookie with the header X-Session-Cookie: 1 on sign-in (login,
     mobile code, first sign-in slip) and refresh. The answer then sets the cookie and leaves
     refreshToken out of the body.
   - The cookie is sent only to /api/v1/auth/refresh (POST: new tokens; DELETE: sign out this
     device). Both need the same header when they read the cookie: SameSite=Strict keeps
     other sites from sending it, and a page elsewhere cannot add the header without CORS
     allowing its origin, so the cookie alone never refreshes or ends anything (CSRF).
   - Clients without the header (scripts, agents, API clients) keep the bearer flow: the
     refresh token in the body, as before. */

export const REFRESH_COOKIE = "school_refresh";
export const REFRESH_COOKIE_PATH = "/api/v1/auth/refresh";
export const COOKIE_HEADER = "x-session-cookie";

const options = sessionCookieOptions(REFRESH_COOKIE_PATH);

/* Did the client ask for (and prove it is) the web app's cookie flow? */
export const wantsCookie = req => req.get(COOKIE_HEADER) === "1";

/* The refresh token the request presents: from the body (API clients, and a browser moving an
   older stored token into the cookie), else from the cookie, which needs the header */
export const presentedRefreshToken = req => {
  if (req.body?.refreshToken) return req.body.refreshToken;
  const fromCookie = readCookie(req, REFRESH_COOKIE);
  if (fromCookie && !wantsCookie(req)) throw forbidden("Missing X-Session-Cookie header");
  return fromCookie;
};

/* The session a refresh names (rate limits): "<tenantId>.<sessionId>" of "<tenantId>.<sessionId>.<secret>",
   so each session has its own bucket and one school's sessions don't share (or exhaust) one */
export const refreshTokenSession = req =>
  String(req.body?.refreshToken ?? readCookie(req, REFRESH_COOKIE) ?? "")
    .split(".")
    .slice(0, 2)
    .map(part => part.slice(0, 40))
    .join(".");

/* A session answer for this client: in cookie mode the refresh token moves to the cookie */
export const deliverSession = (req, res, session) => {
  if (!session?.refreshToken || !wantsCookie(req)) return session;
  const { refreshToken, ...rest } = session;
  res.cookie(REFRESH_COOKIE, refreshToken, {
    ...options,
    maxAge: Math.max(0, new Date(session.refreshTokenExpiresAt).getTime() - Date.now())
  });
  return rest;
};

export const clearRefreshCookie = res => res.clearCookie(REFRESH_COOKIE, options);
