import env from "../../../../common/config/env.config.js";
import { cache } from "../../../../common/cache/cache.js";
import { tooManyRequests } from "../../../../common/http/errors.js";
import { sleep } from "../../../../common/utils/async.util.js";
import { plural } from "../../../../common/utils/format.util.js";

/* Password-guessing protection, shared by all API instances through the cache. Counted per
   (school, account): tenantKey is the school (or "platform", or the unknown school a sign-in
   named), so failures in one school never lock the same person out of another (AUD-046).
   - An attempt is claimed BEFORE the password is checked, so parallel bursts count.
   - From one IP (per account): at most `perIp` counted attempts per window, then 429 for
     that IP only. A refused attempt is not counted anywhere else (AUD-049), so one IP
     cannot push the account-wide counter.
   - From anywhere (per account, against distributed guessing): past `perIp` failures each
     further attempt waits a little longer (progressive delay, up to MAX_DELAY_MS), and past
     `fromAnywhere` attempts are refused, but never from an IP the account signed in from
     recently (`trusted`, kept TRUSTED_DAYS): the owner's usual places keep working while
     strangers guess. Resetting the password lifts the account-wide counter (clearAccount).
   - Unknown emails are counted the same way, so the answers reveal no accounts.
   - A successful sign-in clears the counters and trusts the IP for this account.
   - limits: { perIp, fromAnywhere } for a stricter account (the admin console's system
     admins); by default AUTH_MAX_FAILED_LOGINS from one IP and ten times that from anywhere. */

const windowSeconds = () => env.auth.lockoutMinutes * 60;
const accountKey = (tenantKey, email) => `auth:attempts:${tenantKey}:${String(email).trim().toLowerCase()}`;
const ipKey = (key, ip) => `${key}:ip:${ip}`;
const trustKey = (tenantKey, email, ip) => `auth:trusted:${tenantKey}:${String(email).trim().toLowerCase()}:${ip}`;
const LIMIT_FROM_ANYWHERE = 10;
const TRUSTED_DAYS = 30;
const BASE_DELAY_MS = 250;
export const MAX_DELAY_MS = 4000;

/* How long attempt n (counted from anywhere) waits before its check: none for the first
   `perIp`, then 250 ms doubling, at most MAX_DELAY_MS */
export const delayFor = (count, perIp) =>
  count <= perIp ? 0 : Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (count - perIp - 1));

const refusal = (blocked, limits, accountWide) => {
  const minutes = Math.max(1, Math.ceil(blocked.ttlSeconds / 60));
  return Object.assign(
    tooManyRequests(
      limits.message?.(minutes) ??
        `Too many sign-in attempts. Try again in ${plural(minutes, "minute")}, or reset your password.`
    ),
    { lockedFor: minutes, accountWide }
  );
};

export const signInThrottle = {
  /* Throws 429 when the limit is reached; otherwise records the attempt (and may wait) */
  claim: async ({ tenantKey, email, ip }, limits = {}) => {
    const key = accountKey(tenantKey, email);
    const perIp = limits.perIp ?? env.auth.maxFailedLogins;
    const fromAnywhereLimit = limits.fromAnywhere ?? env.auth.maxFailedLogins * LIMIT_FROM_ANYWHERE;

    const fromIp = await cache.increment(ipKey(key, ip), windowSeconds());
    if (fromIp.value > perIp) throw refusal(fromIp, limits, false);

    if (await cache.get(trustKey(tenantKey, email, ip))) return;
    const fromAnywhere = await cache.increment(key, windowSeconds());
    if (fromAnywhere.value > fromAnywhereLimit) {
      /* Not this IP's attempt after all: it never reached the check */
      await cache.decrement(ipKey(key, ip));
      throw refusal(fromAnywhere, limits, true);
    }
    const wait = delayFor(fromAnywhere.value, perIp);
    if (wait) await sleep(wait);
  },

  /* An attempt that turned out not to be a failure (AUD-046: the password was right in
     another of the person's schools): take it back from both counters */
  refund: async ({ tenantKey, email, ip }) => {
    const key = accountKey(tenantKey, email);
    await Promise.all([cache.decrement(ipKey(key, ip)), cache.decrement(key)]);
  },

  /* Signed in: both counters cleared, and this IP trusted for the account */
  clear: async ({ tenantKey, email, ip }) => {
    const key = accountKey(tenantKey, email);
    await Promise.all([
      cache.del(ipKey(key, ip)),
      cache.del(key),
      cache.set(trustKey(tenantKey, email, ip), true, TRUSTED_DAYS * 86_400)
    ]);
  },

  /* The password was reset (AUD-049): the account-wide counter, and the resetting IP's */
  clearAccount: async ({ tenantKey, email, ip }) => {
    const key = accountKey(tenantKey, email);
    await Promise.all([cache.del(key), ip && cache.del(ipKey(key, ip))]);
  }
};
