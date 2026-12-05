import { randomBytes } from "node:crypto";
import { base32Encode } from "../../../../common/crypto/totp.js";
import { digest } from "../../../../common/crypto/tokens.js";

/* Recovery codes: for a system admin who lost the authenticator app. Ten codes of 50 random
   bits ("k7d2m-q9x4p"), shown once; only their SHA-256 digests are stored, and each works once. */
export const RECOVERY_CODE_COUNT = 10;

const normalise = code =>
  String(code ?? "")
    .toLowerCase()
    .replace(/[^a-z2-7]/g, "");

export const recoveryCodeDigest = code => digest(`platform-recovery:${normalise(code)}`);

/* -> { codes: ["k7d2m-q9x4p", …], digests: [...] } */
export const newRecoveryCodes = () => {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const text = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    return `${text.slice(0, 5)}-${text.slice(5)}`;
  });
  return { codes, digests: codes.map(recoveryCodeDigest) };
};

/* A plausible recovery code (letters and digits 2-7, ten of them) */
export const looksLikeRecoveryCode = code => normalise(code).length === 10;
