import env from "../../../../common/config/env.config.js";
import { accepted, created, ok } from "../../../../common/http/responses.js";
import { deliverSession } from "../../shared/utils/refreshCookie.util.js";
import { clientInfo } from "../../shared/utils/request.util.js";
import { sendOtpJob } from "../jobs/otp.job.js";
import { otpService } from "../services/otp.service.js";

export const otpController = {
  request: async (req, res) => {
    await sendOtpJob.enqueue({ phone: req.body.phone });
    return accepted(
      res,
      { expiresInSeconds: env.auth.otpTtlSeconds, resendAfterSeconds: env.auth.otpResendSeconds },
      "If this number is registered with a school, a sign-in code is on its way by SMS."
    );
  },

  /* 201 with a session, or 200 with the accounts to choose from (no session yet) */
  verify: async (req, res) => {
    const result = await otpService.verify(req.body, clientInfo(req));
    if (result.chooseAccount) return ok(res, result, "Choose an account to continue");
    return created(
      res,
      deliverSession(req, res, result),
      `Signed in as ${result.user.firstName} ${result.user.lastName}`
    );
  }
};
