import { revokeUserTokens } from "../../../../common/auth/revocation.js";
import { ROLE_GROUPS } from "../../../../common/auth/roles.js";
import { hashPassword, verifyPassword } from "../../../../common/crypto/password.js";
import { digest, randomToken } from "../../../../common/crypto/tokens.js";
import { transaction } from "../../../../common/database/postgres.js";
import { forbidden, notFound, unprocessable } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { EMAIL_NOT_SET_UP, email, emailNotSetUp } from "../../../../common/messaging/email.js";
import { runInTenant } from "../../../../common/tenancy/context.js";
import { findTenantByCode, getTenant } from "../../../../common/tenancy/tenant.service.js";
import { dispatchService } from "../../../communication/messaging/index.js";
import { accountService } from "../../../users/accounts/index.js";
import { sessionService } from "../../sessions/index.js";
import { TOKEN_TTL_HOURS } from "../../shared/constants/auth.constants.js";
import { familyAccess } from "../../shared/services/familyAccess.service.js";
import { authEmails } from "../../shared/utils/authEmails.util.js";
import { signInThrottle } from "../../shared/utils/signInThrottle.util.js";
import { authTokenRepository } from "../repositories/authToken.repository.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LINK_INVALID = "This link is invalid or has expired. Ask for a new one.";

/* New single-use link; earlier unused links of the user stop working */
const issueToken = (ctx, userId, purpose, createdBy) =>
  transaction(async tx => {
    await authTokenRepository.spendUnused(ctx.tenantId, userId, { dbc: tx });
    /* The link names its school: "<schoolId>.<secret>" (only the digest is stored) */
    const token = `${ctx.tenantId}.${randomToken()}`;
    await authTokenRepository.create(
      ctx.tenantId,
      {
        userId,
        purpose,
        tokenHash: digest(token),
        expiresAt: new Date(Date.now() + TOKEN_TTL_HOURS[purpose] * 3_600_000),
        createdBy
      },
      { dbc: tx }
    );
    return token;
  });

/* Email a reset link to the account with this address in the current school, if it is active */
const sendResetIn = async (school, address) => {
  const ctx = { tenantId: school.id, role: "SYSTEM" };
  const user = await accountService.credentials.find(ctx, address);
  if (!user || user.status !== "ACTIVE") return;
  const token = await issueToken(ctx, user.id, "RESET", null);
  await email.send(authEmails.reset({ user, school, token, hours: TOKEN_TTL_HOURS.RESET }));
};

/* Spend a link, inside its school's databases */
const spendLink = async ({ token, password }, client = {}) => {
  /* Cheap check first: no 32 MB hash for a link that cannot work */
  const known = await authTokenRepository.findUsable(digest(token));
  if (!known) throw unprocessable(LINK_INVALID);
  const passwordHash = await hashPassword(password);
  const outcome = await transaction(async tx => {
    const row = await authTokenRepository.lockByHash(digest(token), { dbc: tx });
    /* A slip's code is spent through /auth/first-sign-in only */
    if (!row || row.purpose === "FIRST_SIGN_IN" || row.usedAt || new Date(row.expiresAt) <= new Date())
      return { error: LINK_INVALID };
    const ctx = { tenantId: row.tenantId, role: "SYSTEM" };
    const [user] = await accountService.findManyByIds(ctx, [row.userId], { dbc: tx });
    if (!user || user.status !== "ACTIVE") return { error: LINK_INVALID };

    await accountService.credentials.setPasswordHash(ctx, user.id, passwordHash, { dbc: tx });
    await authTokenRepository.spendUnused(row.tenantId, user.id, { dbc: tx });
    await sessionService.revokeAllForUser(ctx, user.id, { reason: "PASSWORD_RESET", dbc: tx });
    return {
      purpose: row.purpose,
      userId: user.id,
      tenantId: row.tenantId,
      email: user.email,
      username: user.username
    };
  });
  if (outcome.error) throw unprocessable(outcome.error);
  /* A new password lifts the account's sign-in lockout (AUD-049): someone who kept it locked
     with wrong guesses cannot keep the owner out once they reset */
  const ip = client.ipAddress ?? "unknown";
  await Promise.all(
    [outcome.email, outcome.username && `username:${outcome.username}`]
      .filter(Boolean)
      .map(account => signInThrottle.clearAccount({ tenantKey: outcome.tenantId, email: account, ip }))
  );
  /* A reset may follow a stolen password: tokens already issued stop working.
       (A first password from an invitation has nothing to end.) */
  if (outcome.purpose === "RESET") await revokeUserTokens(outcome.userId);
  return outcome;
};

export const credentialService = {
  /* Email set-password links to accounts that have never had a password.
     Only ADMIN may invite privileged accounts. */
  invite: async (ctx, userIds) => {
    const accounts = await accountService.findManyByIds(ctx, [...new Set(userIds)]);
    const found = new Set(accounts.map(a => a.id));
    const missing = userIds.filter(id => !found.has(id));
    if (missing.length) throw unprocessable(`userIds not found: ${missing.join(", ")}`);
    if (ctx.role !== "ADMIN" && accounts.some(a => ROLE_GROUPS.STAFF_ROLES.includes(a.role))) {
      throw forbidden("Only an administrator can invite staff with privileged roles");
    }

    const school = await getTenant(ctx.tenantId);
    const logins = await familyAccess.studentLogins(ctx, accounts);
    const invited = [];
    const skipped = [];
    for (const user of accounts) {
      if (user.status !== "ACTIVE") {
        skipped.push({ userId: user.id, reason: "The account is not active" });
      } else if (!user.email) {
        skipped.push({ userId: user.id, reason: "No email: issue a first sign-in slip instead" });
      } else if (logins.get(user.id)?.allowed === false) {
        skipped.push({ userId: user.id, reason: logins.get(user.id).reason });
      } else if (user.passwordChangedAt) {
        skipped.push({ userId: user.id, reason: "The account already has a password; use password reset" });
      } else {
        const token = await issueToken(ctx, user.id, "INVITE", ctx.userId);
        /* One address the provider refuses (or an outage) skips that person, with its reason,
           instead of failing the batch after the earlier ones were already sent */
        try {
          await email.send(authEmails.invite({ user, school, token, hours: TOKEN_TTL_HOURS.INVITE }));
          invited.push(user.id);
        } catch (err) {
          logger.warn({ err, userId: user.id, tenantId: ctx.tenantId }, "Invitation email not sent");
          skipped.push({
            userId: user.id,
            email: user.email,
            reason: emailNotSetUp(err)
              ? `${EMAIL_NOT_SET_UP}: ask the platform's operators`
              : `The email couldn't be sent: ${err.response ?? err.message}`
          });
        }
      }
    }
    return { invited, skipped };
  },

  /* For other modules (the admin console): invite one account that has no password yet. The
     link goes only to the account's own email, with an SMS to its phone saying so; the caller is told where it was
     sent, never the link, so whoever asked for it cannot use it (AUD-037).
     -> { expiresAt, sentTo: { email, sms }, sent (the email went),
          emailProblem: null | "NOT_SET_UP" (the platform's email set-up, not the address)
                        | "NOT_DELIVERED" (the provider refused or failed for this address) } */
  sendInvitation: async (ctx, userId) => {
    const [user] = await accountService.findManyByIds(ctx, [userId]);
    if (!user || user.status !== "ACTIVE") throw unprocessable("The account is not active");
    if (user.passwordChangedAt) throw unprocessable("The account already has a password; use password reset");
    const school = await getTenant(ctx.tenantId);
    const token = await issueToken(ctx, user.id, "INVITE", ctx.userId ?? null);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_HOURS.INVITE * 3_600_000);
    let emailProblem = null;
    const deliver = async (channel, send) => {
      try {
        await send();
        return true;
      } catch (error) {
        logger.error({ err: error, tenantId: ctx.tenantId, userId: user.id, channel }, "Invitation not delivered");
        if (channel === "email") emailProblem = emailNotSetUp(error) ? "NOT_SET_UP" : "NOT_DELIVERED";
        return false;
      }
    };
    const sentTo = {
      email: await deliver("email", () =>
        email.send(authEmails.invite({ user, school, token, hours: TOKEN_TTL_HOURS.INVITE }))
      ),
      /* A registered DLT template (AUD-033) cannot carry the link (variables hold 30
         characters): the SMS tells the administrator where the link went */
      sms: user.phoneE164
        ? await deliver("sms", () =>
            dispatchService.send(ctx, {
              channel: "SMS",
              to: user.phoneE164,
              templateKey: "ACCOUNT_INVITE",
              variables: { days: Math.round(TOKEN_TTL_HOURS.INVITE / 24) },
              ref: { type: "INVITATION", id: user.id },
              exempt: true
            })
          )
        : false
    };
    /* Sent: the link reached the email (the SMS only points to it) */
    return { expiresAt, sentTo, sent: sentTo.email, emailProblem };
  },

  /* Job body for a reset request. The HTTP request only queues it, so the answer and its
     timing are the same whether or not the account exists.
     { schoolCode, email }: that school; { tenantId, email }: the current school (a request
     without a school code is split into one job per school, see credential.job.js) */
  sendResetLink: async ({ schoolCode, tenantId, email: address }) => {
    if (tenantId) return sendResetIn(await getTenant(tenantId), address);
    const school = await findTenantByCode(schoolCode);
    if (school) await runInTenant(school.id, async () => sendResetIn(await getTenant(school.id), address));
  },

  /* The schools a reset request without a school code goes to */
  resetSchools: address => accountService.credentials.schoolsFor(address, { limit: null }),

  /* Spend an invitation or reset link: set the password and end every session */
  resetPassword: async ({ token, password }, client) => {
    const [tenantId] = String(token).split(".");
    if (!UUID.test(tenantId ?? "")) throw unprocessable(LINK_INVALID);
    try {
      return await runInTenant(tenantId, () => spendLink({ token, password }, client));
    } catch (error) {
      if (error.status === 404 || error.status === 403) throw unprocessable(LINK_INVALID);
      throw error;
    }
  },

  /* How an account can sign in (AUD-013): mine, or (the office) anyone's in the school */
  signInMethods: async (ctx, userId = ctx.userId) => {
    const user = await accountService.credentials.findById(ctx, userId);
    if (!user) throw notFound("User");
    const family = ["STUDENT", "PARENT"].includes(user.role);
    const studentLogin = user.role === "STUDENT" ? await familyAccess.canSignIn(ctx, user) : null;
    const allowed = studentLogin?.allowed !== false;
    return {
      userId: user.id,
      role: user.role,
      email: user.email ?? null,
      username: user.username ?? null,
      phone: user.phone ?? null,
      hasPassword: Boolean(user.passwordHash),
      methods: {
        emailPassword: allowed && Boolean(user.email && user.passwordHash),
        usernamePassword: allowed && Boolean(user.username && user.passwordHash),
        /* Families only, with an Indian mobile number */
        mobileCode: allowed && family && Boolean(user.phoneE164)
      },
      phoneUsableForCode: family && Boolean(user.phoneE164),
      studentLogin: studentLogin && { allowed: studentLogin.allowed, reason: studentLogin.reason }
    };
  },

  /* Signed in: change my password; my other devices are signed out */
  changePassword: async (ctx, { currentPassword, newPassword }, client) => {
    const user = await accountService.credentials.findById(ctx, ctx.userId);
    /* Guessing the current password with a stolen access token is limited like sign-in */
    const attempt = { tenantKey: ctx.tenantId, email: user?.email ?? ctx.userId, ip: client.ipAddress ?? "unknown" };
    await signInThrottle.claim(attempt);
    if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
      throw unprocessable("The current password is incorrect");
    }
    await signInThrottle.clear(attempt);
    if (currentPassword === newPassword) throw unprocessable("The new password must be different from the current one");
    const passwordHash = await hashPassword(newPassword);
    return transaction(async tx => {
      await accountService.credentials.setPasswordHash(ctx, ctx.userId, passwordHash, { dbc: tx });
      /* Reset links requested before the change stop working */
      await authTokenRepository.spendUnused(ctx.tenantId, ctx.userId, { dbc: tx });
      return sessionService.revokeAllForUser(ctx, ctx.userId, {
        exceptId: ctx.sessionId,
        reason: "PASSWORD_CHANGED",
        dbc: tx
      });
    });
  },

  /* The account's email changed (by the office): the old address is told, earlier links
     stop working and every session ends, so a changed email cannot be used to take over
     an account quietly through password reset. */
  emailChanged: async ({ tenantId, userId, oldEmail, newEmail }) => {
    const ctx = { tenantId, role: "SYSTEM" };
    const [user] = await accountService.findManyByIds(ctx, [userId]);
    const school = await getTenant(tenantId);
    await transaction(async tx => {
      await authTokenRepository.spendUnused(tenantId, userId, { dbc: tx });
      await sessionService.revokeAllForUser(ctx, userId, { reason: "EMAIL_CHANGED", dbc: tx });
    });
    await revokeUserTokens(userId);
    if (user && oldEmail) await email.send(authEmails.emailChanged({ user, school, oldEmail, newEmail }));
  }
};
