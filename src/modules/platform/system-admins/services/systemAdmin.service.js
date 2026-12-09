import env from "../../../../common/config/env.config.js";
import { decryptField, encryptField } from "../../../../common/crypto/fieldEncryption.js";
import { hashPassword, needsRehash, verifyPassword } from "../../../../common/crypto/password.js";
import { generateTotpSecret, totpUri, verifyTotp } from "../../../../common/crypto/totp.js";
import { conflict, unauthorized, unprocessable } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { qrSvgDataUrl } from "../../../../common/utils/qrCode.util.js";
import { signInThrottle } from "../../../auth/index.js";
import { BAD_CODE, BAD_CREDENTIALS, LOCKED } from "../../shared/constants/platform.constants.js";
import { readChallenge, signChallenge } from "../../shared/utils/signInChallenge.util.js";
import { systemAdminRepository } from "../repositories/systemAdmin.repository.js";
import { looksLikeRecoveryCode, newRecoveryCodes, recoveryCodeDigest } from "../utils/recoveryCodes.util.js";

const summary = admin => ({
  id: admin.id,
  name: admin.name,
  email: admin.email,
  twoFactorEnabledAt: admin.totpEnabledAt ?? null,
  ...(admin.recoveryCodesLeft !== undefined && { recoveryCodesLeft: admin.recoveryCodesLeft })
});

/* Lockout (AUD-036): counted per account in the shared cache (Redis with several instances),
   so neither a second IP nor a second API process starts from zero. The account is the admin's
   id when the email is known, else the normalised email (unknown emails are counted alike).
   Passwords and authenticator codes have separate counters with the same limits. */
const limits = () => ({
  perIp: env.platform.maxFailedLogins,
  fromAnywhere: env.platform.accountMaxFailedLogins,
  message: LOCKED
});
const passwordAttempt = (account, client) => ({
  tenantKey: "platform",
  email: account,
  ip: client.ipAddress ?? "unknown"
});
const codeAttempt = (admin, client) => ({
  tenantKey: "platform-code",
  email: admin.id,
  ip: client.ipAddress ?? "unknown"
});

export const normaliseEmail = email =>
  String(email ?? "")
    .trim()
    .toLowerCase();

const claim = async (attempt, onLocked) => {
  try {
    await signInThrottle.claim(attempt, limits());
  } catch (error) {
    if (error.status === 429) await onLocked?.(error);
    throw error;
  }
};

/* The second factor is checked: last sign-in, counters cleared */
const signedIn = async (admin, client) => {
  await systemAdminRepository.update(admin.id, { lastLoginAt: new Date() });
  await Promise.all([
    signInThrottle.clear(passwordAttempt(admin.id, client)),
    signInThrottle.clear(codeAttempt(admin, client))
  ]);
  logger.info({ systemAdminId: admin.id, ip: client.ipAddress }, "System admin signed in");
  return summary(await systemAdminRepository.findById(admin.id));
};

/* The admin a challenge names, still active, with its secrets */
const challengedAdmin = async payload => {
  const admin = await systemAdminRepository.findSecrets(payload.systemAdminId);
  const revoked =
    admin?.sessionsValidAfter && Number(payload.iatMs ?? 0) < new Date(admin.sessionsValidAfter).getTime();
  if (!admin || admin.status !== "ACTIVE" || revoked) throw unauthorized(BAD_CREDENTIALS);
  return admin;
};

/* A code from the app, accepted once (its 30-second step is recorded) */
const acceptCode = async (admin, code) => {
  if (!admin?.totpSecret) return false;
  const step = verifyTotp(decryptField(admin.totpSecret), code, { afterStep: admin.totpLastStep });
  return step !== null && (await systemAdminRepository.claimTotpStep(admin.id, step));
};

export const systemAdminService = {
  /* Step 1, the password. One hash check whether or not the admin exists, so timing reveals
     nothing. -> { secondFactor: "TOTP", challenge, expiresAt } or, for an admin without an
     authenticator app yet, { secondFactor: "ENROL", challenge, expiresAt, enrolment } with a
     new secret to add to the app (confirmed with confirmEnrolment). A session needs both.
     hooks: { failed, locked } (the audit trail). */
  login: async ({ email, password }, client = {}, hooks = {}) => {
    const normalised = normaliseEmail(email);
    const admin = await systemAdminRepository.findCredentials(normalised);
    await claim(passwordAttempt(admin?.id ?? `email:${normalised}`, client), error =>
      hooks.locked?.({ admin, email: normalised, error })
    );
    const valid = await verifyPassword(password, admin?.passwordHash);
    if (!admin || !valid || admin.status !== "ACTIVE") {
      logger.warn({ systemAdminId: admin?.id ?? null, ip: client.ipAddress }, "System admin sign-in refused");
      await hooks.failed?.({
        admin,
        email: normalised,
        reason: !admin ? "UNKNOWN_EMAIL" : !valid ? "PASSWORD" : "DISABLED"
      });
      throw unauthorized(BAD_CREDENTIALS);
    }
    if (needsRehash(admin.passwordHash)) {
      await systemAdminRepository.update(admin.id, { passwordHash: await hashPassword(password) });
    }
    if (admin.totpSecret && admin.totpEnabledAt) {
      return { admin: summary(admin), secondFactor: "TOTP", ...signChallenge(admin, "verify") };
    }
    /* Not enrolled yet (a new admin, or after a reset): a new secret for the app */
    const secret = generateTotpSecret();
    await systemAdminRepository.update(admin.id, { totpPendingSecret: encryptField(secret) });
    const issuer = env.platform.totpIssuer;
    const otpauthUri = totpUri({ secret, issuer, account: admin.email });
    return {
      admin: summary(admin),
      secondFactor: "ENROL",
      ...signChallenge(admin, "enrol"),
      /* qrCode: the setup link as a QR code (an SVG data URL) for the app to scan (U15) */
      enrolment: { secret, issuer, account: admin.email, otpauthUri, qrCode: qrSvgDataUrl(otpauthUri) }
    };
  },

  /* Step 2, a code from the authenticator app or one recovery code -> { admin,
     usedRecoveryCode, recoveryCodesLeft? } */
  verifySecondFactor: async ({ challenge, code, recoveryCode }, client = {}, hooks = {}) => {
    const admin = await challengedAdmin(readChallenge(challenge, "verify"));
    await claim(codeAttempt(admin, client), error => hooks.locked?.({ admin, error }));
    if (recoveryCode) {
      const left = looksLikeRecoveryCode(recoveryCode)
        ? await systemAdminRepository.consumeRecoveryCode(admin.id, recoveryCodeDigest(recoveryCode))
        : null;
      if (left === null) {
        await hooks.failed?.({ admin, reason: "RECOVERY_CODE" });
        throw unauthorized("That recovery code is not right, or it was used already.");
      }
      logger.warn({ systemAdminId: admin.id, left }, "System admin signed in with a recovery code");
      return { admin: await signedIn(admin, client), usedRecoveryCode: true, recoveryCodesLeft: left };
    }
    if (!(await acceptCode(admin, code))) {
      await hooks.failed?.({ admin, reason: "CODE" });
      throw unauthorized(BAD_CODE);
    }
    return { admin: await signedIn(admin, client), usedRecoveryCode: false };
  },

  /* Enrolment: the first code from the newly added app confirms it. -> { admin,
     recoveryCodes } (ten, shown this once) */
  confirmEnrolment: async ({ challenge, code }, client = {}, hooks = {}) => {
    const admin = await challengedAdmin(readChallenge(challenge, "enrol"));
    if (!admin.totpPendingSecret) throw unauthorized("Please enter your email and password again.");
    await claim(codeAttempt(admin, client), error => hooks.locked?.({ admin, error }));
    const secret = decryptField(admin.totpPendingSecret);
    const step = verifyTotp(secret, code);
    if (step === null) {
      await hooks.failed?.({ admin, reason: "ENROL_CODE" });
      throw unauthorized(BAD_CODE);
    }
    const { codes, digests } = newRecoveryCodes();
    await systemAdminRepository.update(admin.id, {
      totpSecret: encryptField(secret),
      totpPendingSecret: null,
      totpEnabledAt: new Date(),
      totpLastStep: step,
      recoveryCodes: digests,
      recoveryCodesGeneratedAt: new Date()
    });
    logger.info({ systemAdminId: admin.id }, "System admin set up an authenticator app");
    return { admin: await signedIn(admin, client), recoveryCodes: codes };
  },

  /* New recovery codes (the old ones stop working); needs a current code from the app */
  regenerateRecoveryCodes: async (systemAdmin, { code }, client = {}) => {
    const admin = await systemAdminRepository.findSecrets(systemAdmin.id);
    await claim(codeAttempt(admin, client));
    if (!(await acceptCode(admin, code))) throw unauthorized(BAD_CODE);
    const { codes, digests } = newRecoveryCodes();
    await systemAdminRepository.update(admin.id, { recoveryCodes: digests, recoveryCodesGeneratedAt: new Date() });
    return codes;
  },

  me: async systemAdmin => summary(await systemAdminRepository.findById(systemAdmin.id)),

  /* Signing out ends every session of the admin (any browser holding a copy of the cookie) */
  logout: async admin => {
    await systemAdminRepository.update(admin.id, { sessionsValidAfter: new Date() });
    logger.info({ systemAdminId: admin.id }, "System admin signed out");
  },

  /* For the CLI (scripts/create-system-admin.js) */
  create: async ({ name, email, password }) => {
    if (await systemAdminRepository.findCredentials(normaliseEmail(email))) {
      throw conflict(`A system admin with email ${email} already exists`);
    }
    return systemAdminRepository.create({
      name,
      email: normaliseEmail(email),
      passwordHash: await hashPassword(password)
    });
  },

  /* A new password also ends the admin's sessions. A disabled admin stays disabled unless
     { enable: true } says otherwise (AUD-167: re-running the CLI never re-enables quietly).
     -> the admin (with reEnabled when it was switched back on), or null for an unknown email */
  setPassword: async (email, password, { enable = false } = {}) => {
    const admin = await systemAdminRepository.findCredentials(normaliseEmail(email));
    if (!admin) return null;
    const disabled = admin.status === "DISABLED";
    if (disabled && !enable) {
      throw unprocessable("That system admin is disabled. Run again with --enable to switch them back on.");
    }
    await systemAdminRepository.update(admin.id, {
      passwordHash: await hashPassword(password),
      ...(disabled && { status: "ACTIVE" }),
      sessionsValidAfter: new Date()
    });
    return { ...summary(admin), reEnabled: disabled };
  },

  /* A lost authenticator app (CLI): the admin sets up a new one at the next sign-in; the old
     secret and recovery codes stop working and every session ends */
  resetTwoFactor: async email => {
    const admin = await systemAdminRepository.findCredentials(normaliseEmail(email));
    if (!admin) return null;
    await systemAdminRepository.update(admin.id, {
      totpSecret: null,
      totpPendingSecret: null,
      totpEnabledAt: null,
      totpLastStep: null,
      recoveryCodes: [],
      recoveryCodesGeneratedAt: null,
      sessionsValidAfter: new Date()
    });
    return summary(admin);
  },

  /* Switch an admin off (CLI): sign-in is refused and every session ends */
  disable: async email => {
    const admin = await systemAdminRepository.findCredentials(normaliseEmail(email));
    if (!admin) return null;
    if (admin.status === "DISABLED") throw unprocessable("That system admin is already disabled");
    await systemAdminRepository.update(admin.id, { status: "DISABLED", sessionsValidAfter: new Date() });
    return summary(admin);
  }
};
