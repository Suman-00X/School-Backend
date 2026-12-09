import jwt from "jsonwebtoken";
import env from "../../../../common/config/env.config.js";
import { unauthorized } from "../../../../common/http/errors.js";
import { CHALLENGE_MINUTES, CHALLENGE_TOKEN_TYPE } from "../constants/platform.constants.js";

/* Between the password and the authenticator code: a short-lived signed token naming the
   system admin and what is left to do ("verify": a code from the app; "enrol": confirm a new
   app), signed with the platform's own key (PLATFORM_JWT_SECRET). It opens nothing by itself:
   no school endpoint takes it (typ, key), and the console's
   session cookie is only set once the second factor is checked. */
export const signChallenge = (admin, purpose) => {
  const expiresAt = new Date(Date.now() + CHALLENGE_MINUTES * 60_000);
  const token = jwt.sign(
    { systemAdminId: admin.id, purpose, typ: CHALLENGE_TOKEN_TYPE, iatMs: Date.now() },
    env.platform.jwtSecret,
    { algorithm: "HS256", expiresIn: CHALLENGE_MINUTES * 60 }
  );
  return { challenge: token, expiresAt };
};

const EXPIRED = "This sign-in took too long. Please enter your email and password again.";

/* -> { systemAdminId, iatMs } for a challenge of this purpose, else 401 */
export const readChallenge = (token, purpose) => {
  let payload;
  try {
    payload = jwt.verify(String(token ?? ""), env.platform.jwtSecret, { algorithms: ["HS256"] });
  } catch {
    throw unauthorized(EXPIRED);
  }
  if (payload?.typ !== CHALLENGE_TOKEN_TYPE || payload.purpose !== purpose || !payload.systemAdminId) {
    throw unauthorized(EXPIRED);
  }
  return payload;
};
