import { created, done, ok } from "../../../../common/http/responses.js";
import { platformAudit } from "../../audit/index.js";
import { clientOf as client } from "../../shared/utils/client.util.js";
import { endSession, startSession } from "../../shared/utils/systemAdminSession.util.js";
import { systemAdminService } from "../services/systemAdmin.service.js";

/* Every sign-in step that fails, and every lockout, goes to the platform audit trail (written
   quietly: a refusal never becomes a 500 because the trail is down) */
const auditHooks = (req, step) => ({
  failed: ({ admin, email, reason }) =>
    platformAudit.recordQuietly({
      actor: admin ? { id: admin.id, email: admin.email } : null,
      client: client(req),
      action: "auth.login.failed",
      outcome: "FAILURE",
      details: { step, reason, ...(!admin && email && { email }) }
    }),
  locked: ({ admin, email, error }) =>
    platformAudit.recordQuietly({
      actor: admin ? { id: admin.id, email: admin.email } : null,
      client: client(req),
      action: "auth.locked",
      outcome: "FAILURE",
      details: {
        step,
        minutes: error.lockedFor,
        accountWide: Boolean(error.accountWide),
        ...(!admin && email && { email })
      }
    })
});

export const systemAdminController = {
  /* Step 1: the password. No session yet: the answer says which second factor comes next */
  login: async (req, res) => {
    const result = await systemAdminService.login(req.body, client(req), auditHooks(req, "password"));
    return ok(
      res,
      result,
      result.secondFactor === "ENROL"
        ? "Set up an authenticator app to finish signing in"
        : "Enter the code from your authenticator app"
    );
  },

  /* Step 2: the code (or a recovery code). The session goes in the cookie only: the answer
     never carries the token */
  verify: async (req, res) => {
    const { admin, usedRecoveryCode, recoveryCodesLeft } = await systemAdminService.verifySecondFactor(
      req.body,
      client(req),
      auditHooks(req, "code")
    );
    await platformAudit.record({
      actor: admin,
      client: client(req),
      action: "auth.login",
      details: {
        secondFactor: usedRecoveryCode ? "RECOVERY_CODE" : "TOTP",
        ...(usedRecoveryCode && { recoveryCodesLeft })
      }
    });
    const expiresAt = startSession(res, admin);
    return created(
      res,
      { systemAdmin: admin, expiresAt, usedRecoveryCode, ...(usedRecoveryCode && { recoveryCodesLeft }) },
      usedRecoveryCode
        ? `Signed in as ${admin.name} with a recovery code; ${recoveryCodesLeft} left`
        : `Signed in as ${admin.name}`
    );
  },

  /* Enrolment: the first code from the new app; the recovery codes are shown this once */
  enrol: async (req, res) => {
    const { admin, recoveryCodes } = await systemAdminService.confirmEnrolment(
      req.body,
      client(req),
      auditHooks(req, "enrolment")
    );
    await platformAudit.record({ actor: admin, client: client(req), action: "auth.totp.enrol" });
    await platformAudit.record({
      actor: admin,
      client: client(req),
      action: "auth.login",
      details: { secondFactor: "TOTP" }
    });
    const expiresAt = startSession(res, admin);
    return created(
      res,
      { systemAdmin: admin, expiresAt, recoveryCodes },
      "Authenticator app set up. Keep the recovery codes somewhere safe: they are shown only now."
    );
  },

  recoveryCodes: async (req, res) => {
    const recoveryCodes = await systemAdminService.regenerateRecoveryCodes(req.systemAdmin, req.body, client(req));
    await platformAudit.record({
      actor: req.systemAdmin,
      client: client(req),
      action: "auth.recovery-codes.regenerate"
    });
    return created(res, { recoveryCodes }, "New recovery codes; the old ones no longer work");
  },

  me: async (req, res) => ok(res, await systemAdminService.me(req.systemAdmin), "Your system admin account"),

  logout: async (req, res) => {
    await systemAdminService.logout(req.systemAdmin);
    await platformAudit.record({ actor: req.systemAdmin, client: client(req), action: "auth.logout" });
    endSession(res);
    return done(res, "Signed out");
  }
};
