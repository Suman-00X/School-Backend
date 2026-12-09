import env from "../../../../common/config/env.config.js";
import { ipKeyGenerator, strictRateLimit } from "../../../../common/http/security.js";
import { phoneDigits } from "../../../../common/messaging/phone.js";
import { refreshTokenSession } from "../utils/refreshCookie.util.js";

const { rateLimitWindowMs: windowMs, rateLimitMax: limit } = env.auth;
const ip = req => ipKeyGenerator(req.ip ?? "");
/* The account a request is about: its email, username, or mobile number (last ten digits) */
const email = req => {
  const { email: address, username, phone } = req.body ?? {};
  if (address || username)
    return String(address ?? username)
      .trim()
      .toLowerCase();
  return phoneDigits(phone).slice(-10);
};

/* Sign-in: per IP + email (one account), and per IP overall (one IP trying many accounts) */
export const loginRateLimit = [
  strictRateLimit({ windowMs, limit, key: req => `${ip(req)}:${email(req)}` }),
  strictRateLimit({ windowMs, limit: limit * 10, key: ip })
];

/* Refresh: per session (school and session id of the body token or the cookie), so a whole
   school never shares one bucket and nobody can exhaust it for others with a school id */
export const refreshRateLimit = strictRateLimit({
  windowMs,
  limit: limit * 6,
  key: req => `session:${refreshTokenSession(req)}`
});

/* Reset requests: per IP + email, and per IP overall */
export const resetRequestRateLimit = [
  strictRateLimit({ windowMs, limit: Math.max(3, Math.floor(limit / 2)), key: req => `${ip(req)}:${email(req)}` }),
  strictRateLimit({ windowMs, limit: limit * 5, key: ip })
];

/* Spending a link: per IP */
export const linkRateLimit = strictRateLimit({ windowMs, limit: limit * 5, key: ip });

/* A sign-in code by SMS (AUD-013): per IP + number, and per IP overall. The number's own limit
   (codes per window, time between two) is in the OTP service, shared by every instance. */
export const otpRequestRateLimit = [
  strictRateLimit({ windowMs, limit: Math.max(3, Math.floor(limit / 2)), key: req => `${ip(req)}:${email(req)}` }),
  strictRateLimit({ windowMs, limit: limit * 5, key: ip })
];
