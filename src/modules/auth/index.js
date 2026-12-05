import { createRouter } from "../../common/http/router.js";
import { credentialRoutes, publicCredentialRoutes } from "./credentials/routes/credential.routes.js";
import { publicSessionRoutes, sessionRoutes } from "./sessions/routes/session.routes.js";
import { publicOtpRoutes } from "./otp/routes/otp.routes.js";
/* The one-time code sender job (auth/otp registers it) */
import "./otp/jobs/otp.job.js";
import { publicSlipRoutes, slipRoutes } from "./slips/routes/slip.routes.js";

export { sessionService } from "./sessions/index.js";
/* For the admin console's sign-in: the same shared lockout counters */
export { signInThrottle } from "./shared/utils/signInThrottle.util.js";

/* Auth module, mounted at /api/v1/auth in two parts:
   - publicAuthRoutes: before authentication (sign-in by email, username or mobile number,
     refresh, password links, first sign-in slips), rate-limited
   - authRoutes: after authentication (sign-out, devices, change password, invitations,
     first sign-in slips, my sign-in methods) */
export const publicAuthRoutes = createRouter();
publicAuthRoutes.__public = true;
publicAuthRoutes.use(publicSessionRoutes);
publicAuthRoutes.use(publicCredentialRoutes);
publicAuthRoutes.use(publicOtpRoutes);
publicAuthRoutes.use(publicSlipRoutes);

export const authRoutes = createRouter();
authRoutes.use(sessionRoutes);
authRoutes.use(credentialRoutes);
authRoutes.use(slipRoutes);
