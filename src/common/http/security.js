import cors from "cors";
import helmet from "helmet";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import jwt from "jsonwebtoken";
import env from "../config/env.config.js";
import { ERROR_CODES } from "./errors.js";
import { SharedRateLimitStore } from "./rateLimitStore.js";

/* Limiters are created in the same order in every instance of a release, so their position
   names their shared counters */
let limiters = 0;
const sharedStore = name => new SharedRateLimitStore(name ?? `limiter${++limiters}`);

const tooMany = (req, res) =>
  res.status(429).json({
    success: false,
    message: "Too many requests. Please slow down and try again shortly.",
    error: { code: ERROR_CODES.TOO_MANY_REQUESTS, requestId: req.id }
  });

/* A stricter limit for sensitive public endpoints (sign-in, password reset).
   key(req): what to count by (default: the client IP). Every call makes its own counter,
   shared by every API instance through Redis when it is configured (rateLimitStore.js). */
export const strictRateLimit = ({ windowMs, limit, key, name }) =>
  rateLimit({
    windowMs,
    limit,
    store: sharedStore(name),
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany,
    keyGenerator: req => (key ? key(req) : ipKeyGenerator(req.ip ?? ""))
  });

export { ipKeyGenerator };

/* Security headers and CORS for the whole app */
export const securityHeaders = () => [
  helmet(),

  cors({
    origin: env.allowedOrigins.length ? env.allowedOrigins : !env.isProduction,
    /* Cookies (the admin console's session) only from the origins listed in ALLOWED_ORIGINS */
    credentials: env.allowedOrigins.length > 0,
    exposedHeaders: ["RateLimit", "RateLimit-Policy", "Retry-After", "Idempotent-Replayed"]
  })
];

/* A request that carries a validly signed access token (checked again, fully, by authenticate) */
const signedIn = req => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return false;
  try {
    const payload = jwt.verify(header.slice(7), env.jwtSecret, { algorithms: ["HS256"] });
    return payload?.typ === "access" && Boolean(payload.userId && payload.tenantId);
  } catch {
    return false;
  }
};

/* General limits (AUD-008). A school's office shares one public IP, and the web app makes
   6-12 calls per page load, 1-4 per view and 15-30 polls per open tab every 15 minutes
   (audit 18, section 7.3), so signed-in traffic is counted per person, not per address:
   - anonymousRateLimit (the whole app): requests without a valid access token, per IP
     (RATE_LIMIT_MAX, default 1,000 per RATE_LIMIT_WINDOW_MS of 15 minutes). Sign-in and reset
     have their own stricter limits (auth module). Signed gateway webhooks are not counted.
   - userRateLimit (after authentication): per school and user (RATE_LIMIT_USER_MAX, default
     1,200 per window: about twice a busy office user with three tabs open).
   Health, readiness and metrics are mounted before both (src/app.js). */
export const anonymousRateLimit = ({ limit = env.rateLimitMax, windowMs = env.rateLimitWindowMs, name } = {}) =>
  rateLimit({
    windowMs,
    limit,
    store: sharedStore(name ?? "anonymous"),
    skip: req => req.path.startsWith("/api/v1/public/payments/") || signedIn(req),
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany
  });

export const userRateLimit = ({ limit = env.rateLimitUserMax, windowMs = env.rateLimitWindowMs, name } = {}) =>
  rateLimit({
    windowMs,
    limit,
    store: sharedStore(name ?? "user"),
    keyGenerator: req => `${req.context.tenantId}:${req.context.userId}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: tooMany
  });
