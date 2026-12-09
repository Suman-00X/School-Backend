import jwt from "jsonwebtoken";
import env from "../../../../common/config/env.config.js";
import { readCookie, sessionCookieOptions } from "../../../../common/http/cookies.js";
import { SESSION_COOKIE, SESSION_COOKIE_PATH, SESSION_TOKEN_TYPE } from "../constants/platform.constants.js";

/* The cookie holds a signed token with typ "platform", signed with the platform's own key
   (PLATFORM_JWT_SECRET, AUD-165), never the school JWT_SECRET: a school token opens nothing
   here, and this one opens nothing in a school.

   Lifetime (AUD-166): at most PLATFORM_SESSION_HOURS from sign-in (startedMs, which also
   lets "sign out everywhere" end it), and PLATFORM_SESSION_IDLE_MINUTES without a request.
   Every request more than ROTATE_AFTER_MS after the token was issued gets a new one (the
   same session, a fresh seenMs), so an active admin stays signed in while a forgotten
   console signs itself out. Secure follows env.secureCookies (https or a non-development
   environment), not NODE_ENV. */

const ROTATE_AFTER_MS = 60_000;
const cookieOptions = sessionCookieOptions(SESSION_COOKIE_PATH);
const absoluteMs = () => env.platform.sessionHours * 3_600_000;
const idleMs = () => env.platform.sessionIdleMinutes * 60_000;

/* iatMs: when the session started (kept across rotations); seenMs: when this token was issued */
const sign = (systemAdminId, startedMs) => {
  const now = Date.now();
  return jwt.sign({ systemAdminId, typ: SESSION_TOKEN_TYPE, iatMs: startedMs, seenMs: now }, env.platform.jwtSecret, {
    algorithm: "HS256",
    expiresIn: Math.max(1, Math.floor((startedMs + absoluteMs() - now) / 1000))
  });
};

const setCookie = (res, token, startedMs) =>
  res.cookie(SESSION_COOKIE, token, {
    ...cookieOptions,
    maxAge: Math.max(0, Math.min(startedMs + absoluteMs(), Date.now() + idleMs()) - Date.now())
  });

/* Start a session: the cookie, and when it expires (absolute end) */
export const startSession = (res, admin) => {
  const startedMs = Date.now();
  setCookie(res, sign(admin.id, startedMs), startedMs);
  return new Date(startedMs + absoluteMs());
};

/* A request inside a live session: a new token once the current one is a minute old */
export const keepSessionAlive = (res, payload) => {
  if (Date.now() - Number(payload.seenMs ?? 0) < ROTATE_AFTER_MS) return;
  const startedMs = Number(payload.iatMs);
  setCookie(res, sign(payload.systemAdminId, startedMs), startedMs);
};

export const endSession = res => res.clearCookie(SESSION_COOKIE, cookieOptions);

/* The session token from the Cookie header, or null */
export const sessionToken = req => readCookie(req, SESSION_COOKIE);

/* -> payload, { expired: true }, { idle: true }, or null when the token is not a system admin session */
export const verifySession = token => {
  try {
    const payload = jwt.verify(token, env.platform.jwtSecret, { algorithms: ["HS256"] });
    if (payload.typ !== SESSION_TOKEN_TYPE || !payload.systemAdminId) return null;
    if (Date.now() - Number(payload.seenMs ?? payload.iatMs ?? 0) > idleMs()) return { idle: true };
    return payload;
  } catch (error) {
    return error.name === "TokenExpiredError" ? { expired: true } : null;
  }
};
