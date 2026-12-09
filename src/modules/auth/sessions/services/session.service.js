import { signAccessToken } from "../../../../common/auth/authenticate.middleware.js";
import { revokeSession } from "../../../../common/auth/revocation.js";
import env from "../../../../common/config/env.config.js";
import { hashPassword, needsRehash, verifyPassword } from "../../../../common/crypto/password.js";
import { digest, randomToken } from "../../../../common/crypto/tokens.js";
import { transaction } from "../../../../common/database/postgres.js";
import { forbidden, notFound, schoolSuspended, unauthorized } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { runInTenant } from "../../../../common/tenancy/context.js";
import { signInSchoolByCode, signInSchoolById } from "../../../../common/tenancy/tenant.service.js";
import { ROLE_GROUPS } from "../../../../common/auth/roles.js";
import { settingsService } from "../../../administration/settings/index.js";
import { accountService } from "../../../users/accounts/index.js";
import { BAD_CREDENTIALS } from "../../shared/constants/auth.constants.js";
import { familyAccess } from "../../shared/services/familyAccess.service.js";
import { actorSnapshot, auditAuth } from "../../shared/utils/authAudit.util.js";
import { signInThrottle } from "../../shared/utils/signInThrottle.util.js";
import { authSessionRepository } from "../repositories/authSession.repository.js";

const SESSION_ENDED = "Your session has ended. Please sign in again.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const summary = user => ({
  id: user.id,
  firstName: user.firstName,
  lastName: user.lastName,
  email: user.email ?? null,
  username: user.username ?? null,
  role: user.role
});

/* The throttle key of a sign-in: the email, or the username (never both) */
const throttleKey = ({ email, username }) => email ?? `username:${username}`;

/* Inactivity sign-out (AUD-128): minutes without use after which a session of this role
   ends; 0 = never (until the refresh token expires) */
export const idleMinutesFor = role =>
  ROLE_GROUPS.ALL_EMPLOYEES.includes(role) ? env.auth.idleMinutesStaff : env.auth.idleMinutesFamily;

const idleMessage = minutes => `You were signed out after ${minutes} minutes without activity. Please sign in again.`;

/* Access token + rotated refresh token for a session. idleTimeoutMinutes: the web app signs
   out after this long without a click or key press (0: no limit) */
const tokens = (user, session, secret) => ({
  tokenType: "Bearer",
  accessToken: signAccessToken({ userId: user.id, tenantId: user.tenantId, role: user.role, sessionId: session.id }),
  expiresIn: env.auth.accessTokenTtlSeconds,
  refreshToken: `${user.tenantId}.${session.id}.${secret}`,
  refreshTokenExpiresAt: session.expiresAt,
  idleTimeoutMinutes: idleMinutesFor(user.role)
});

/* Email-only sign-in checks the password in at most this many of the person's schools (each
   check is one password hash); a person in more is asked to use the school's own link (AUD-131) */
export const MAX_SIGN_IN_SCHOOLS = 20;
const TOO_MANY_SCHOOLS =
  "The email or password is incorrect. This email is used in many schools: sign in with the link in an email from your school (it names the school).";

/* Two tabs refreshing at once: the loser presents the token the winner just rotated.
   Within this window that is refused without ending the session. */
const ROTATION_GRACE_MS = 30_000;

const DISABLED = "This account is disabled. Please contact the school office.";

/* One school's answer to an email (or username) and password, inside the school's databases.
   The attempt is claimed first (lockout), and there is always one hash check, so timing
   does not reveal unknown accounts
   -> { outcome: MATCH | WRONG | DISABLED | NO_LOGIN | LOCKED | SUSPENDED, user?, reason?, attempt }.
   A WRONG answer is recorded by the caller (recordFailure), which knows whether the password
   was right in another of the person's schools (then it is not a failure at all, AUD-046).
   A suspended school's database is opened for this check only: the right password hears that
   the school is suspended, a wrong one gets the usual answer. */
const checkPassword = async (tenant, { email, username, password }, client) => {
  const attempt = { tenantKey: tenant.id, email: throttleKey({ email, username }), ip: client.ipAddress ?? "unknown" };
  try {
    await signInThrottle.claim(attempt);
  } catch (error) {
    if (error.status === 429) return { outcome: "LOCKED", error };
    throw error;
  }
  const suspended = tenant.status === "SUSPENDED";
  return runInTenant(
    tenant.id,
    async () => {
      const ctx = { tenantId: tenant.id, role: "SYSTEM" };
      const user = await accountService.credentials.find(ctx, email ? { email } : { username });
      const valid = await verifyPassword(password, user?.passwordHash);
      if (!user || !valid) return { outcome: "WRONG", tenant, user, attempt };
      if (user.status !== "ACTIVE") return { outcome: "DISABLED" };
      await signInThrottle.clear(attempt);
      if (suspended) return { outcome: "SUSPENDED" };
      /* A young child followed through a parent's account (AUD-013) */
      const access = await familyAccess.canSignIn(ctx, user);
      if (!access.allowed) return { outcome: "NO_LOGIN", reason: access.reason };
      return { outcome: "MATCH", tenant, user };
    },
    { allowSuspended: suspended }
  );
};

/* A wrong password in one school: the security log of that school says so */
const recordFailure = ({ tenant, user }, client) => {
  if (!user) return;
  runInTenant(
    tenant.id,
    () =>
      auditAuth({
        tenantId: tenant.id,
        userId: user.id,
        role: user.role,
        actor: actorSnapshot(user),
        event: "login.failed",
        statusCode: 401,
        ...client
      }),
    { allowSuspended: tenant.status === "SUSPENDED" }
  ).catch(error => logger.warn({ err: error, tenantId: tenant.id }, "Could not record a failed sign-in"));
};

/* A new session for a checked account, inside its school's databases. password: to upgrade
   an old hash (null when signed in otherwise); method: how (audit: login, login.otp, …) */
const startSession = (tenant, user, password, client, { event = "login" } = {}) =>
  runInTenant(tenant.id, async () => {
    const ctx = { tenantId: tenant.id, role: "SYSTEM" };
    const rehash = password && needsRehash(user.passwordHash) ? { passwordHash: await hashPassword(password) } : {};
    await accountService.credentials.recordLogin(ctx, user.id, rehash);

    const secret = randomToken();
    const session = await authSessionRepository.create(tenant.id, {
      userId: user.id,
      refreshHash: digest(secret),
      expiresAt: new Date(Date.now() + env.auth.refreshTokenTtlDays * 86_400_000),
      userAgent: client.userAgent,
      ipAddress: client.ipAddress
    });
    auditAuth({
      tenantId: tenant.id,
      userId: user.id,
      role: user.role,
      actor: actorSnapshot(user),
      event,
      statusCode: 201,
      ...client
    });

    return {
      ...tokens(user, session, secret),
      user: summary(user),
      school: { id: tenant.id, name: tenant.name, code: tenant.code }
    };
  });

/* Signed in to a named school (code or id): the same answer as before schools were found
   by email. Unknown school: the same claim, hash check and answer as a wrong password. */
const signInToSchool = async (tenant, unknownKey, credentials, client) => {
  if (!tenant) {
    await signInThrottle.claim({
      tenantKey: unknownKey,
      email: throttleKey(credentials),
      ip: client.ipAddress ?? "unknown"
    });
    await verifyPassword(credentials.password, null);
    throw unauthorized(BAD_CREDENTIALS);
  }
  const result = await checkPassword(tenant, credentials, client);
  if (result.outcome === "LOCKED") throw result.error;
  if (result.outcome === "WRONG") {
    recordFailure(result, client);
    throw unauthorized(BAD_CREDENTIALS);
  }
  if (result.outcome === "DISABLED") throw forbidden(DISABLED);
  if (result.outcome === "SUSPENDED") throw schoolSuspended();
  if (result.outcome === "NO_LOGIN") throw forbidden(result.reason);
  const session = await startSession(tenant, result.user, credentials.password, client);
  /* Self-healing: an account the login directory missed is listed from now on */
  await accountService.credentials.signedIn({ tenantId: tenant.id, role: "SYSTEM" }, result.user);
  return session;
};

/* One school's check when the email may be in several: a school that cannot answer
   (suspended since the look-up, database down) never blocks the others */
const checkSafely = (tenant, credentials, client) =>
  checkPassword(tenant, credentials, client).catch(error => {
    if (error.status === 403 || error.status === 404) return { outcome: "WRONG" };
    logger.error({ err: error, tenantId: tenant.id }, "Sign-in check failed in one school");
    return { outcome: "ERROR", error };
  });

/* What the person picks from when the password is right in several schools */
const schoolChoice = ({ tenant, user }) =>
  runInTenant(tenant.id, async () => ({
    id: tenant.id,
    name: tenant.name,
    code: tenant.code,
    role: user.role,
    logoUrl: await settingsService.logoUrl({ tenantId: tenant.id, role: "SYSTEM" }).catch(() => null)
  }));

/* Outcomes that mean the password itself was right in that school */
const PASSWORD_RIGHT = new Set(["MATCH", "DISABLED", "SUSPENDED", "NO_LOGIN"]);

/* Signed in by email alone: the password is checked in every school that has the email
   (at most MAX_SIGN_IN_SCHOOLS, side by side), and only schools where it is right are ever named.
   - right in one school: signed in there
   - right in several: { chooseSchool, schools }; the client signs in again with schoolId
   - right nowhere: 403 when it was right for disabled accounts only; 429 when a school
     could not be checked because of a lockout (500 when it could not answer); else 401
     (which also says to use the school's link when the email is in more schools than checked).
   Disabled or locked accounts in one school never block the others. Where the password was
   wrong but right in another school, that school's attempt is taken back and nothing is
   logged there: using one school never locks the person out of another (AUD-046). */
const signInByEmail = async (credentials, client) => {
  const found = await accountService.credentials.schoolsFor(
    credentials.email ? { email: credentials.email } : { username: credentials.username },
    { includeSuspended: true, limit: MAX_SIGN_IN_SCHOOLS + 1 }
  );
  if (!found.length) return signInToSchool(null, "directory", credentials, client);
  const schools = found.slice(0, MAX_SIGN_IN_SCHOOLS);

  const results = await Promise.all(schools.map(tenant => checkSafely(tenant, credentials, client)));
  const wrong = results.filter(r => r.outcome === "WRONG" && r.attempt);
  if (results.some(r => PASSWORD_RIGHT.has(r.outcome)))
    await Promise.all(wrong.map(r => signInThrottle.refund(r.attempt)));
  else wrong.forEach(r => recordFailure(r, client));
  const matches = results.filter(r => r.outcome === "MATCH");
  if (matches.length === 1) return startSession(matches[0].tenant, matches[0].user, credentials.password, client);
  if (matches.length > 1) return { chooseSchool: true, schools: await Promise.all(matches.map(schoolChoice)) };

  if (results.some(r => r.outcome === "SUSPENDED")) throw schoolSuspended();
  if (results.some(r => r.outcome === "DISABLED")) throw forbidden(DISABLED);
  const noLogin = results.find(r => r.outcome === "NO_LOGIN");
  if (noLogin) throw forbidden(noLogin.reason);
  const unchecked = results.find(r => r.outcome === "LOCKED") ?? results.find(r => r.outcome === "ERROR");
  if (unchecked) throw unchecked.error;
  throw unauthorized(found.length > MAX_SIGN_IN_SCHOOLS ? TOO_MANY_SCHOOLS : BAD_CREDENTIALS);
};

/* Rotate a refresh token, inside the school's databases */
const rotate = async (tenantId, sessionId, secret, client) => {
  const outcome = await transaction(async tx => {
    const session = await authSessionRepository.lockById(sessionId, { dbc: tx });
    if (!session || session.revokedAt || new Date(session.expiresAt) <= new Date()) return { error: SESSION_ENDED };

    const presented = digest(secret);
    if (presented !== session.refreshHash) {
      const justRotated =
        presented === session.previousRefreshHash && Date.now() - new Date(session.lastUsedAt) < ROTATION_GRACE_MS;
      if (justRotated) return { error: "This refresh token was just replaced. Use the newest one." };
      /* Any other token for this session is an old one: a sign of theft. End the session. */
      await authSessionRepository.update(
        session.tenantId,
        session.id,
        { revokedAt: new Date(), revokedReason: "REUSED" },
        { dbc: tx }
      );
      return { error: "This sign-in was ended for your security. Please sign in again.", revoke: session.id };
    }

    const ctx = { tenantId: session.tenantId, role: "SYSTEM" };
    const [user] = await accountService.findManyByIds(ctx, [session.userId], { dbc: tx });
    /* Not used for longer than the role's inactivity limit (AUD-128): ended */
    const idle = user && idleMinutesFor(user.role);
    if (idle && Date.now() - new Date(session.lastUsedAt ?? session.createdAt).getTime() > idle * 60_000) {
      await authSessionRepository.update(
        session.tenantId,
        session.id,
        { revokedAt: new Date(), revokedReason: "IDLE" },
        { dbc: tx }
      );
      return { error: idleMessage(idle), revoke: session.id };
    }
    if (!user || user.status !== "ACTIVE") {
      await authSessionRepository.update(
        session.tenantId,
        session.id,
        { revokedAt: new Date(), revokedReason: "ACCOUNT_DISABLED" },
        { dbc: tx }
      );
      return { error: SESSION_ENDED, revoke: session.id };
    }
    /* A student whose own sign-in was turned off since (class, student or parents) */
    if (!(await familyAccess.canSignIn(ctx, user)).allowed) {
      await authSessionRepository.update(
        session.tenantId,
        session.id,
        { revokedAt: new Date(), revokedReason: "ACCOUNT_DISABLED" },
        { dbc: tx }
      );
      return { error: SESSION_ENDED, revoke: session.id };
    }

    const next = randomToken();
    const updated = await authSessionRepository.update(
      session.tenantId,
      session.id,
      {
        refreshHash: digest(next),
        previousRefreshHash: presented,
        lastUsedAt: new Date(),
        userAgent: client.userAgent ?? session.userAgent,
        ipAddress: client.ipAddress ?? session.ipAddress
      },
      { dbc: tx }
    );
    return { result: { ...tokens(user, updated, next), user: summary(user) } };
  });
  /* The school too, so a browser that only has the cookie knows where it is signed in */
  if (outcome.result) {
    const school = await signInSchoolById(tenantId);
    if (school) outcome.result.school = { id: school.id, name: school.name, code: school.code };
  }

  /* Revocations and errors happen after commit, so the session row change sticks */
  if (outcome.revoke) await revokeSession(outcome.revoke);
  if (outcome.error) throw unauthorized(outcome.error);
  return outcome.result;
};

export const sessionService = {
  /* For other auth submodules (sign-in by mobile number, first sign-in slips): a session for
     an account they checked themselves -> the same answer as login */
  startFor: (tenant, user, client, { event }) => startSession(tenant, user, null, client, { event }),

  /* What a school is called in a chooser (name, code, logo) */
  schoolChoice: (tenant, user) => schoolChoice({ tenant, user }),

  /* Sign in with email and password -> tokens, or the schools to choose from when the
     password is right in more than one. schoolId (after choosing) or schoolCode (older
     clients) names the school and skips the search. */
  login: async ({ email, username, password, schoolId, schoolCode }, client) => {
    const credentials = email ? { email, password } : { username, password };
    if (schoolId) return signInToSchool(await signInSchoolById(schoolId), `id:${schoolId}`, credentials, client);
    if (schoolCode) {
      const unknownKey = `code:${String(schoolCode).trim().toUpperCase()}`;
      return signInToSchool(await signInSchoolByCode(schoolCode), unknownKey, credentials, client);
    }
    return signInByEmail(credentials, client);
  },

  /* Exchange a refresh token for new tokens. The refresh token rotates: the old one
     stops working, and presenting it again (a sign of theft) ends the session.
     The token names its school: "<schoolId>.<sessionId>.<secret>". */
  refresh: async (refreshToken, client) => {
    const [tenantId, sessionId, secret] = String(refreshToken).split(".");
    if (!UUID.test(tenantId ?? "") || !UUID.test(sessionId ?? "") || !secret) throw unauthorized(SESSION_ENDED);
    try {
      return await runInTenant(tenantId, () => rotate(tenantId, sessionId, secret, client));
    } catch (error) {
      if (error.status === 404 || error.status === 403) throw unauthorized(SESSION_ENDED);
      throw error;
    }
  },

  /* Sign out the device a refresh token belongs to (the web app's cookie, which reaches only
     /auth/refresh). A token that is the session's current one, or the one just replaced, ends
     it; anything else changes nothing. -> true when a session ended */
  logoutByRefreshToken: async refreshToken => {
    const [tenantId, sessionId, secret] = String(refreshToken ?? "").split(".");
    if (!UUID.test(tenantId ?? "") || !UUID.test(sessionId ?? "") || !secret) return false;
    try {
      const ended = await runInTenant(tenantId, () =>
        transaction(async tx => {
          const session = await authSessionRepository.lockById(sessionId, { dbc: tx });
          const presented = digest(secret);
          if (!session || session.revokedAt) return false;
          if (presented !== session.refreshHash && presented !== session.previousRefreshHash) return false;
          await authSessionRepository.update(
            session.tenantId,
            session.id,
            { revokedAt: new Date(), revokedReason: "LOGOUT" },
            { dbc: tx }
          );
          return true;
        })
      );
      if (ended) await revokeSession(sessionId);
      return ended;
    } catch (error) {
      if (error.status === 404 || error.status === 403) return false;
      throw error;
    }
  },

  /* Sign out this device */
  logout: async ctx => {
    if (!ctx.sessionId) return false;
    await authSessionRepository.update(ctx.tenantId, ctx.sessionId, { revokedAt: new Date(), revokedReason: "LOGOUT" });
    await revokeSession(ctx.sessionId);
    return true;
  },

  /* The signed-in user's devices, current one marked */
  list: async ctx =>
    (await authSessionRepository.listLive(ctx.tenantId, ctx.userId)).map(session => ({
      id: session.id,
      createdAt: session.createdAt,
      lastUsedAt: session.lastUsedAt,
      expiresAt: session.expiresAt,
      userAgent: session.userAgent,
      ipAddress: session.ipAddress,
      current: session.id === ctx.sessionId
    })),

  /* Sign out one of my devices */
  revoke: async (ctx, sessionId) => {
    const session = (await authSessionRepository.listLive(ctx.tenantId, ctx.userId)).find(s => s.id === sessionId);
    if (!session) throw notFound("Session");
    await authSessionRepository.update(ctx.tenantId, sessionId, {
      revokedAt: new Date(),
      revokedReason: "SIGNED_OUT_REMOTELY"
    });
    await revokeSession(sessionId);
  },

  /* For the framework's request check while the shared cache is down: is this session still
     signed in (not revoked, not expired)? */
  isLive: async (ctx, sessionId) => {
    const session = await authSessionRepository.findById(ctx.tenantId, sessionId);
    return Boolean(session && !session.revokedAt && new Date(session.expiresAt) > new Date());
  },

  /* For the platform (a school suspended): end every session in the school; its access tokens
     are revoked by the caller (revokeTenantTokens). Inside the school's context. */
  revokeEveryone: (ctx, reason) => authSessionRepository.revokeEveryone(ctx.tenantId, { reason }),

  /* For credentials: end a user's sessions (all, or all but the current one) */
  revokeAllForUser: async (ctx, userId, { exceptId, reason, dbc }) => {
    const ids = await authSessionRepository.revokeAll(ctx.tenantId, userId, { exceptId, reason, dbc });
    await Promise.all(ids.map(revokeSession));
    return ids.length;
  }
};
