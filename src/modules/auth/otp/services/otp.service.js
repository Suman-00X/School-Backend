import { randomInt, randomUUID } from "node:crypto";
import env from "../../../../common/config/env.config.js";
import { cache } from "../../../../common/cache/cache.js";
import { keyedDigest, safeEqual } from "../../../../common/crypto/integrity.js";
import { tooManyRequests, unauthorized } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { maskPhone } from "../../../../common/messaging/phone.js";
import { runInTenant } from "../../../../common/tenancy/context.js";
import { phoneDigest } from "../../../../common/tenancy/directory.js";
import { dispatchService } from "../../../communication/messaging/index.js";
import { accountService } from "../../../users/accounts/index.js";
import { sessionService } from "../../sessions/index.js";
import { familyAccess } from "../../shared/services/familyAccess.service.js";
import { actorSnapshot, auditAuth } from "../../shared/utils/authAudit.util.js";
import { plural } from "../../../../common/utils/format.util.js";

/* Sign-in by mobile number with a one-time code by SMS (AUD-013).
   - Only family accounts (students, parents) are listed by number; a student whose own
     sign-in is off is never a candidate.
   - The code: 6 digits, kept only as HMAC(key, number digest + challenge id + code) in the
     shared cache, valid OTP_TTL_SECONDS. A new request replaces it.
   - Limits, per number and shared by every API instance: OTP_MAX_SENDS codes per
     AUTH_LOCKOUT_MINUTES window and OTP_RESEND_SECONDS between two; OTP_MAX_ATTEMPTS wrong
     codes lock the number for AUTH_LOCKOUT_MINUTES (and void the code). Per IP: the route's
     rate limits.
   - The request answers the same whether or not the number is known (202); the code is sent
     by a job (sendCode), so timing reveals nothing either.
   - One number, several accounts (a parent and a child, or a family in two schools): after
     the right code the person picks the account; the code stays valid until it is used.
   - Every request, wrong code, lockout and sign-in is in the audit trail of each school the
     number has an account in. */

const WRONG = "The code is wrong or has expired. Check the SMS, or ask for a new code.";
const key = (digest, part) => `auth:otp:${part}:${digest}`;
const windowSeconds = () => env.auth.lockoutMinutes * 60;
const codeHash = (digest, id, code) => keyedDigest("auth-otp", `${digest}:${id}:${code}`);

/* The accounts a number may sign in to now: active family accounts, in active schools,
   allowed to sign in -> [{ tenant: { id, code, name }, user }] */
const candidatesFor = async e164 => {
  const listed = await accountService.credentials.accountsForPhone(e164);
  const bySchool = new Map();
  for (const row of listed) {
    const school = bySchool.get(row.tenantId) ?? {
      tenant: { id: row.tenantId, code: row.code, name: row.name },
      userIds: []
    };
    school.userIds.push(row.userId);
    bySchool.set(row.tenantId, school);
  }
  const out = [];
  for (const { tenant, userIds } of bySchool.values()) {
    try {
      const users = await runInTenant(tenant.id, async () => {
        const ctx = { tenantId: tenant.id, role: "SYSTEM" };
        const found = (await accountService.credentials.findByPhone(ctx, e164, userIds)).filter(
          user => user.status === "ACTIVE" && ["STUDENT", "PARENT"].includes(user.role)
        );
        const logins = await familyAccess.studentLogins(ctx, found);
        return found.filter(user => logins.get(user.id)?.allowed !== false);
      });
      for (const user of users) out.push({ tenant, user });
    } catch (error) {
      /* A school that cannot answer (suspended since, database down) never blocks the others */
      logger.error({ err: error, tenantId: tenant.id }, "Sign-in by mobile number: a school could not be checked");
    }
  }
  return out;
};

const auditAll = (candidates, event, statusCode, client = {}) =>
  Promise.all(
    candidates.map(({ tenant, user }) =>
      runInTenant(tenant.id, () =>
        auditAuth({
          tenantId: tenant.id,
          userId: user.id,
          role: user.role,
          actor: actorSnapshot(user),
          event,
          statusCode,
          ...client
        })
      ).catch(() => {})
    )
  );

const lockedError = ttlSeconds =>
  tooManyRequests(
    `Too many wrong codes for this number. Try again in ${plural(Math.max(1, Math.ceil(ttlSeconds / 60)), "minute")}.`
  );

export const otpService = {
  /* Job body: make and send a code, if the number has an account and its limits allow */
  sendCode: async ({ phone: e164 }) => {
    const digest = phoneDigest(e164);
    if (await cache.get(key(digest, "lock"), { strict: true })) return { sent: false, reason: "locked" };
    if (await cache.get(key(digest, "recent"), { strict: true })) return { sent: false, reason: "too soon" };
    const sends = await cache.get(key(digest, "sends"), { strict: true });
    if ((sends ?? 0) >= env.auth.otpMaxSends) return { sent: false, reason: "too many" };

    const candidates = await candidatesFor(e164);
    if (!candidates.length) return { sent: false, reason: "unknown" };

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const id = randomUUID();
    const ttl = env.auth.otpTtlSeconds;
    await cache.set(
      key(digest, "code"),
      { id, hash: codeHash(digest, id, code), expiresAt: Date.now() + ttl * 1000 },
      ttl,
      { strict: true }
    );

    /* Sent under the first school that can (its sender, its count; never stopped by a limit) */
    let sentBy = null;
    for (const { tenant } of candidates) {
      if (sentBy) break;
      try {
        await runInTenant(tenant.id, () =>
          dispatchService.send(
            { tenantId: tenant.id },
            {
              channel: "SMS",
              to: e164,
              templateKey: "OTP",
              variables: { code, minutes: Math.max(1, Math.round(ttl / 60)) },
              ref: { type: "OTP" },
              exempt: true
            }
          )
        );
        sentBy = tenant;
      } catch (error) {
        if (!error.skipDelivery && !error.permanent) throw error;
        logger.warn(
          { err: error, tenantId: tenant.id, to: maskPhone(e164) },
          "Sign-in code not sent through this school"
        );
      }
    }
    if (!sentBy) {
      await cache.del(key(digest, "code"));
      await auditAll(candidates, "otp.undeliverable", 503);
      return { sent: false, reason: "undeliverable" };
    }
    await cache.set(key(digest, "recent"), 1, env.auth.otpResendSeconds || 1, { strict: true });
    await cache.increment(key(digest, "sends"), windowSeconds());
    await auditAll(candidates, "otp.requested", 202);
    return { sent: true, schoolId: sentBy.id };
  },

  /* { phone, code, schoolId?, userId? } -> a session, or { chooseAccount, accounts } */
  verify: async ({ phone: e164, code, schoolId, userId }, client) => {
    const digest = phoneDigest(e164);
    const locked = await cache.get(key(digest, "lock"), { strict: true });
    if (locked) throw lockedError(Math.ceil((locked.until - Date.now()) / 1000));

    const challenge = await cache.get(key(digest, "code"), { strict: true });
    const right =
      challenge && challenge.expiresAt > Date.now() && safeEqual(codeHash(digest, challenge.id, code), challenge.hash);
    if (!right) {
      const fails = await cache.increment(key(digest, "fails"), windowSeconds());
      const candidates = await candidatesFor(e164);
      if (fails.value >= env.auth.otpMaxAttempts) {
        const until = Date.now() + windowSeconds() * 1000;
        await cache.set(key(digest, "lock"), { until }, windowSeconds(), { strict: true });
        await cache.del(key(digest, "code"));
        await cache.del(key(digest, "fails"));
        await auditAll(candidates, "otp.locked", 429, client);
        throw lockedError(windowSeconds());
      }
      await auditAll(candidates, "otp.failed", 401, client);
      throw unauthorized(WRONG);
    }

    const candidates = await candidatesFor(e164);
    if (!candidates.length) throw unauthorized(WRONG);
    let chosen = candidates.length === 1 ? candidates[0] : null;
    if (schoolId || userId) {
      chosen = candidates.find(c => c.tenant.id === schoolId && c.user.id === userId) ?? null;
      if (!chosen) throw unauthorized("Pick one of the accounts this number signs in to.");
    }
    if (!chosen) {
      return {
        chooseAccount: true,
        accounts: await Promise.all(
          candidates.map(async ({ tenant, user }) => {
            const school = await sessionService.schoolChoice(tenant, user);
            return {
              schoolId: tenant.id,
              schoolName: tenant.name,
              schoolCode: tenant.code,
              logoUrl: school.logoUrl ?? null,
              userId: user.id,
              firstName: user.firstName,
              lastName: user.lastName,
              role: user.role
            };
          })
        )
      };
    }

    /* Spend the code once: of two requests at once, one wins */
    const claim = await cache.increment(`auth:otp:used:${challenge.id}`, env.auth.otpTtlSeconds);
    if (claim.value !== 1) throw unauthorized(WRONG);
    await cache.del(key(digest, "code"));
    await cache.del(key(digest, "fails"));
    return sessionService.startFor(chosen.tenant, chosen.user, client, { event: "login.otp" });
  }
};
