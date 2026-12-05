/* auth/otp: sign-in by mobile number with a one-time code by SMS (AUD-013) */
import "./jobs/otp.job.js";

export { publicOtpRoutes } from "./routes/otp.routes.js";
export { otpService } from "./services/otp.service.js";
