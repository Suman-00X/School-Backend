import { createHash, randomBytes } from "node:crypto";

/* Follow-up tokens of anonymous tickets (AUD-141). An anonymous ticket stores no raiser: the
   raiser gets a random token when raising it (shown once, kept by the web app on the device)
   and sends it back in the X-Helpdesk-Follow-Up header, comma-separated with any others, to
   list and work the ticket. Only its SHA-256 is stored (reporter_token_hash). */

export const FOLLOW_UP_HEADER = "x-helpdesk-follow-up";
export const MAX_FOLLOW_UP_TOKENS = 100;
/* 32 random bytes, base64url without padding */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const newFollowUpToken = () => randomBytes(32).toString("base64url");
export const hashFollowUpToken = token => createHash("sha256").update(token).digest("hex");

/* The header's well-formed tokens (others are ignored), at most MAX_FOLLOW_UP_TOKENS -> hashes */
export const followUpHashes = header =>
  [
    ...new Set(
      String(header ?? "")
        .split(",")
        .map(token => token.trim())
        .filter(token => TOKEN.test(token))
    )
  ]
    .slice(0, MAX_FOLLOW_UP_TOKENS)
    .map(hashFollowUpToken);
