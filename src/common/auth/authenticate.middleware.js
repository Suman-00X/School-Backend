import jwt from "jsonwebtoken";
import env from "../config/env.config.js";
import { schoolSuspended, unauthorized } from "../http/errors.js";
import { tenantRecord } from "../tenancy/context.js";
import { isRevoked } from "./revocation.js";
import { assertAccountLive, assertSessionLive } from "./accountState.js";
import { ALL_ROLES } from "./roles.js";

/* Verifies the Bearer access token and sets req.context = { tenantId, userId, role, sessionId }.
   Every service receives this context; tenant isolation starts here. */
export const authenticate = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    throw unauthorized("Missing or malformed Authorization header. Expected: Bearer <token>");
  }

  let payload;
  try {
    payload = jwt.verify(header.slice(7), env.jwtSecret, { algorithms: ["HS256"] });
  } catch (error) {
    throw unauthorized(
      error.name === "TokenExpiredError" ? "Your session has expired. Please sign in again." : "Invalid token"
    );
  }

  /* Only access tokens of a session open the API (not a token minted for another purpose) */
  if (
    payload.typ !== "access" ||
    !payload.sid ||
    !payload.userId ||
    !payload.tenantId ||
    !ALL_ROLES.includes(payload.role)
  ) {
    throw unauthorized("Invalid token");
  }
  /* A suspended school: say so, before "your session has ended" (its tokens were revoked too);
     a deleted one: the session has ended */
  const school = await tenantRecord(payload.tenantId);
  if (!school) throw unauthorized("Your session has ended. Please sign in again.");
  if (school.status === "SUSPENDED") throw schoolSuspended();
  let revoked;
  try {
    revoked = await isRevoked(payload);
  } catch (error) {
    /* The shared cache is down: the session's own row decides (AR-A2-5) */
    if (error.status !== 503) throw error;
    await assertSessionLive(payload);
  }
  if (revoked) throw unauthorized("Your session has ended. Please sign in again.");
  /* The account as stored still matches the token: active, same role (AUD-042) */
  await assertAccountLive(payload);

  req.context = {
    tenantId: payload.tenantId,
    userId: payload.userId,
    role: payload.role,
    sessionId: payload.sid
  };

  next();
};

/* Issue an access token for a signed-in session */
export const signAccessToken = ({ userId, tenantId, role, sessionId }) =>
  jwt.sign({ userId, tenantId, role, sid: sessionId, typ: "access", iatMs: Date.now() }, env.jwtSecret, {
    algorithm: "HS256",
    expiresIn: env.auth.accessTokenTtlSeconds
  });
