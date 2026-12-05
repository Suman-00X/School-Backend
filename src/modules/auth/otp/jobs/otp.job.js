import { defineJob } from "../../../../common/jobs/queue.js";
import { otpService } from "../services/otp.service.js";

/* A sign-in code by SMS: made and sent here, so the request answers the same, in the same
   time, whether or not the number has an account (AUD-013) */
export const sendOtpJob = defineJob("auth.sendSignInCode", otpService.sendCode, { attempts: 3, backoffMs: 2000 });
