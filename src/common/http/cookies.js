import env from "../config/env.config.js";

/* Session cookies (no cookie-parser dependency): the school app's refresh cookie and the
   admin console's session. httpOnly (page scripts cannot read them), SameSite=Strict, and
   Secure outside a plain-http development or test setup (env.secureCookies). */

/* The value of one cookie from the Cookie header, or null */
export const readCookie = (req, name) => {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim()) || null;
      } catch {
        return null;
      }
    }
  }
  return null;
};

/* The attributes of a session cookie sent only to `path` */
export const sessionCookieOptions = path => ({
  httpOnly: true,
  secure: env.secureCookies,
  sameSite: "strict",
  path
});
