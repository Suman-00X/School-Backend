import { created, done, ok } from "../../../../common/http/responses.js";
import { endSession, startSession } from "../../shared/utils/systemAdminSession.util.js";
import { systemAdminService } from "../services/systemAdmin.service.js";

const client = req => ({ ipAddress: req.ip, userAgent: req.get("user-agent") });

export const systemAdminController = {
  /* Step 1: the password. No session yet: the answer says which second factor comes next */
  login: async (req, res) => {
    const result = await systemAdminService.login(req.body, client(req));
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
      client(req)
    );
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
    const { admin, recoveryCodes } = await systemAdminService.confirmEnrolment(req.body, client(req));
    const expiresAt = startSession(res, admin);
    return created(
      res,
      { systemAdmin: admin, expiresAt, recoveryCodes },
      "Authenticator app set up. Keep the recovery codes somewhere safe: they are shown only now."
    );
  },

  recoveryCodes: async (req, res) => {
    const recoveryCodes = await systemAdminService.regenerateRecoveryCodes(req.systemAdmin, req.body, client(req));
    return created(res, { recoveryCodes }, "New recovery codes; the old ones no longer work");
  },

  me: async (req, res) => ok(res, await systemAdminService.me(req.systemAdmin), "Your system admin account"),

  logout: async (req, res) => {
    await systemAdminService.logout(req.systemAdmin);
    endSession(res);
    return done(res, "Signed out");
  }
};
