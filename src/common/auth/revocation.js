import env from "../config/env.config.js";
import { cache } from "../cache/cache.js";
import { serviceUnavailable } from "../http/errors.js";

/* Access tokens are short-lived JWTs that are not looked up in the database.
   To end them before they expire (logout, password reset, deactivation), a revocation
   marker is kept in the cache for as long as such a token could still be valid.
   Redis (REDIS_URL) is required in production (D-02); development may use the in-memory cache.
   Markers never degrade silently: when the cache cannot be read or written, the request
   fails with 503 instead of letting a revoked token through or losing a sign-out. */

const strictly = async run => {
  try {
    return await run();
  } catch {
    throw serviceUnavailable("Sign-in state is unavailable right now. Please try again shortly.");
  }
};

const sessionKey = sessionId => `auth:session:${sessionId}:revoked`;
const userKey = userId => `auth:user:${userId}:validAfter`;
const ttl = () => env.auth.accessTokenTtlSeconds + 60;

/* One session (logout) */
export const revokeSession = sessionId =>
  strictly(() => cache.set(sessionKey(sessionId), true, ttl(), { strict: true }));

/* Every token of a user issued before now (password reset, deactivation) */
export const revokeUserTokens = userId =>
  strictly(() => cache.set(userKey(userId), Date.now(), ttl(), { strict: true }));

/* Every token of a school issued before now (the school was suspended: tokens from before
   stay dead after it is resumed) */
const tenantKey = tenantId => `auth:tenant:${tenantId}:validAfter`;
export const revokeTenantTokens = tenantId =>
  strictly(() => cache.set(tenantKey(tenantId), Date.now(), ttl(), { strict: true }));

/* When a token was issued, in ms (iatMs is ours; iat is whole seconds) */
const issuedAt = payload => payload.iatMs ?? payload.iat * 1000;

/* payload: a verified access token { userId, sid?, iat, iatMs? } */
export const isRevoked = payload =>
  strictly(async () => {
    if (payload.sid && (await cache.get(sessionKey(payload.sid), { strict: true }))) return true;
    const validAfter = await cache.get(userKey(payload.userId), { strict: true });
    if (validAfter !== undefined && issuedAt(payload) < validAfter) return true;
    const schoolValidAfter = payload.tenantId
      ? await cache.get(tenantKey(payload.tenantId), { strict: true })
      : undefined;
    return schoolValidAfter !== undefined && issuedAt(payload) < schoolValidAfter;
  });
