import { randomInt } from "node:crypto";
import AuditLog from "../../../../common/audit/auditLog.model.js";
import { revokeUserTokens } from "../../../../common/auth/revocation.js";
import env from "../../../../common/config/env.config.js";
import { hashPassword } from "../../../../common/crypto/password.js";
import { digest } from "../../../../common/crypto/tokens.js";
import { transaction } from "../../../../common/database/postgres.js";
import { unprocessable } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { runInTenant } from "../../../../common/tenancy/context.js";
import { getTenant } from "../../../../common/tenancy/tenant.service.js";
import { schoolFormatter } from "../../../../common/utils/format.util.js";
import { accountService } from "../../../users/accounts/index.js";
import { parentService } from "../../../users/parents/index.js";
import { studentService } from "../../../users/students/index.js";
import { authTokenRepository } from "../../credentials/repositories/authToken.repository.js";
import { sessionService } from "../../sessions/index.js";
import { familyAccess } from "../../shared/services/familyAccess.service.js";
import { signInThrottle } from "../../shared/utils/signInThrottle.util.js";

/* First sign-in slips (AUD-013): for a student or parent without a usable email, the office
   prints a slip with the school's code, the account's username and a one-time code. The
   person sets their own password with it (POST /auth/first-sign-in) and is signed in.
   - The code: 8 characters without look-alikes (XXXX-XXXX), valid FIRST_SIGN_IN_SLIP_DAYS,
     shown once in the answer. Only a digest bound to the school and the account is kept
     (auth_tokens, purpose FIRST_SIGN_IN); a new slip voids the earlier slip and links.
   - Students and parents only (staff sign in with their email); not for a student without
     their own sign-in. An account that already has a password gets one only with reissue.
   - Every slip issued is in the audit trail (who, for whom, the username; never the code). */

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const INVALID = "The username or code is wrong, or the slip has expired. Ask the school office for a new slip.";

const newCode = () => {
  const chars = Array.from({ length: 8 }, () => ALPHABET[randomInt(0, ALPHABET.length)]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
};
/* Typed back in any case, with or without the dash or spaces */
const normalise = code =>
  String(code)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
const codeDigest = (tenantId, userId, code) => digest(`first-sign-in:${tenantId}:${userId}:${normalise(code)}`);

/* A username for an account without one: its student or parent code ("stu26-1-000007"),
   else its name; a number is added while taken */
const proposeUsername = async (ctx, user) => {
  const profile =
    user.role === "STUDENT"
      ? await studentService.findByUserId(ctx, user.id)
      : await parentService.findByUserId(ctx, user.id);
  const fromCode = profile?.studentCode ?? profile?.parentCode;
  const base =
    String(fromCode ?? `${user.firstName}.${user.lastName}`)
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9._-]+/g, "")
      .replace(/^[^a-z0-9]+/, "")
      .slice(0, 34) || "user";
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? (base.length >= 3 ? base : `${base}001`) : `${base}-${n}`;
    if (await accountService.usernameFree(ctx, candidate)) return candidate;
  }
  throw unprocessable(`No free username for ${user.firstName} ${user.lastName}: set one by hand`);
};

/* The expiry as the school reads it (its time zone, D-90) */
const audit = async (ctx, user, username, expiresAt) =>
  AuditLog.create({
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    role: ctx.role,
    permission: "auth.slips.issue",
    method: "POST",
    path: "/api/v1/auth/sign-in-slips",
    statusCode: 201,
    entityId: user.id,
    summary: `First sign-in slip issued for ${user.firstName} ${user.lastName} (${user.role}), username ${username}, valid until ${schoolFormatter(await getTenant(ctx.tenantId)).date(expiresAt)}`
  }).catch(error => logger.warn({ err: error }, "Could not record the slip in the audit trail"));

/* Spend a slip in one school -> { user } or null (not this school's) */
const spendIn = async (tenant, { username, code, password }, client) =>
  runInTenant(tenant.id, async () => {
    const ctx = { tenantId: tenant.id, role: "SYSTEM" };
    const attempt = {
      tenantKey: `slip:${tenant.id}`,
      email: `username:${username}`,
      ip: client.ipAddress ?? "unknown"
    };
    await signInThrottle.claim(attempt);
    const user = await accountService.credentials.find(ctx, { username });
    if (!user) return null;
    /* A student whose own sign-in was turned off since the slip was printed: the slip is not spent */
    if (!(await familyAccess.canSignIn(ctx, user)).allowed) return null;
    const tokenHash = codeDigest(tenant.id, user.id, code);
    if (!(await authTokenRepository.findUsable(tokenHash))) return null;
    const passwordHash = await hashPassword(password);
    const spent = await transaction(async tx => {
      const row = await authTokenRepository.lockByHash(tokenHash, { dbc: tx });
      if (!row || row.purpose !== "FIRST_SIGN_IN" || row.usedAt || new Date(row.expiresAt) <= new Date()) return null;
      const [account] = await accountService.findManyByIds(ctx, [row.userId], { dbc: tx });
      if (!account || account.status !== "ACTIVE") return null;
      await accountService.credentials.setPasswordHash(ctx, account.id, passwordHash, { dbc: tx });
      await authTokenRepository.spendUnused(tenant.id, account.id, { dbc: tx });
      await sessionService.revokeAllForUser(ctx, account.id, { reason: "PASSWORD_RESET", dbc: tx });
      return account;
    });
    if (!spent) return null;
    await signInThrottle.clear(attempt);
    await revokeUserTokens(spent.id);
    return { user: { ...user, ...spent } };
  });

export const slipService = {
  /* { userIds, reissue } -> { school, signInUrl, slips: [{ userId, name, role, username, code, expiresAt }], skipped } */
  issue: async (ctx, { userIds, reissue = false }) => {
    const ids = [...new Set(userIds)];
    const accounts = await accountService.findManyByIds(ctx, ids);
    const found = new Set(accounts.map(a => a.id));
    const missing = ids.filter(id => !found.has(id));
    if (missing.length) throw unprocessable(`userIds not found: ${missing.join(", ")}`);
    const logins = await familyAccess.studentLogins(ctx, accounts);
    const credentials = new Map(
      await Promise.all(accounts.map(async a => [a.id, await accountService.credentials.findById(ctx, a.id)]))
    );

    const school = await getTenant(ctx.tenantId);
    const expiresAt = new Date(Date.now() + env.auth.slipTtlDays * 86_400_000);
    const slips = [];
    const skipped = [];
    for (const user of accounts) {
      const name = `${user.firstName} ${user.lastName}`.trim();
      const reason = !["STUDENT", "PARENT"].includes(user.role)
        ? "Slips are for students and parents; staff sign in with their email"
        : user.status !== "ACTIVE"
          ? "The account is not active"
          : logins.get(user.id)?.allowed === false
            ? logins.get(user.id).reason
            : credentials.get(user.id)?.passwordHash && !reissue
              ? "The account already has a password: issue again with reissue (the old password stops working once the slip is used)"
              : null;
      if (reason) {
        skipped.push({ userId: user.id, name, reason });
        continue;
      }
      const username =
        user.username ?? (await accountService.setUsername(ctx, user.id, await proposeUsername(ctx, user))).username;
      const code = newCode();
      await transaction(async tx => {
        await authTokenRepository.spendUnused(ctx.tenantId, user.id, { dbc: tx });
        await authTokenRepository.create(
          ctx.tenantId,
          {
            userId: user.id,
            purpose: "FIRST_SIGN_IN",
            tokenHash: codeDigest(ctx.tenantId, user.id, code),
            expiresAt,
            createdBy: ctx.userId
          },
          { dbc: tx }
        );
      });
      await audit(ctx, user, username, expiresAt);
      slips.push({ userId: user.id, name, role: user.role, username, code, expiresAt });
    }
    return {
      school: { name: school?.name ?? null, code: school?.code ?? null },
      signInUrl: `${env.webAppUrl.replace(/\/$/, "")}/first-sign-in`,
      slips,
      skipped
    };
  },

  /* Public: { username, code, password } -> a session in the school whose slip it is */
  spend: async (body, client) => {
    const schools = await accountService.credentials.schoolsFor({ username: body.username });
    for (const tenant of schools) {
      const result = await spendIn(tenant, body, client);
      if (result) return sessionService.startFor(tenant, result.user, client, { event: "login.slip" });
    }
    if (!schools.length) {
      await signInThrottle.claim({
        tenantKey: "slip:directory",
        email: `username:${body.username}`,
        ip: client.ipAddress ?? "unknown"
      });
    }
    throw unprocessable(INVALID);
  }
};
