import { accepted, done, ok } from "../../../../common/http/responses.js";
import { clientInfo } from "../../shared/utils/request.util.js";
import { passwordResetJob } from "../jobs/credential.job.js";
import { credentialService } from "../services/credential.service.js";
import { plural } from "../../../../common/utils/format.util.js";

export const credentialController = {
  invite: async (req, res) => {
    const result = await credentialService.invite(req.context, req.body.userIds);
    const skipped = result.skipped.length ? `, ${result.skipped.length} skipped` : "";
    return ok(res, result, `${plural(result.invited.length, "invitation")} sent${skipped}`);
  },

  requestReset: async (req, res) => {
    const { schoolCode, email } = req.body;
    await passwordResetJob.enqueue({ ...(schoolCode && { schoolCode }), email });
    return accepted(res, null, "If an account matches, we have emailed a link to reset the password.");
  },

  reset: async (req, res) => {
    const { purpose } = await credentialService.resetPassword(req.body, clientInfo(req));
    return done(
      res,
      purpose === "INVITE" ? "Password set. You can now sign in." : "Password changed. Please sign in again."
    );
  },

  myMethods: async (req, res) => ok(res, await credentialService.signInMethods(req.context), "Your ways to sign in"),

  methodsOf: async (req, res) =>
    ok(res, await credentialService.signInMethods(req.context, req.params.userId), "Ways this account can sign in"),

  change: async (req, res) => {
    const signedOut = await credentialService.changePassword(req.context, req.body, clientInfo(req));
    return done(res, `Password changed${signedOut ? `; ${plural(signedOut, "other device")} signed out` : ""}`);
  }
};
