import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/* Time-based one-time passwords (RFC 6238 over RFC 4226 HOTP): HMAC-SHA1, 30-second steps,
   6 digits, the defaults every authenticator app (Google Authenticator, Microsoft
   Authenticator, Authy, 1Password…) uses. Secrets are 20 random bytes, shown to the person in
   base32 (RFC 4648) and as an otpauth:// URI for a QR code.

     const secret = generateTotpSecret();
     const url = totpUri({ secret, issuer: "School platform", account: "owner@example.com" });
     const step = verifyTotp(secret, "123456", { afterStep: lastUsedStep }); // number | null

   The caller stores the step a code was accepted for and passes it back as afterStep, so the
   same code (or an older one) cannot be used twice. */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;

export const base32Encode = buffer => {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
};

export const base32Decode = text => {
  const clean = String(text)
    .toUpperCase()
    .replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error("Invalid base32 secret");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
};

/* A new secret, base32 (32 characters for 20 bytes) */
export const generateTotpSecret = () => base32Encode(randomBytes(20));

/* RFC 4226 HOTP for one counter value */
export const hotp = (secret, counter) => {
  const key = base32Decode(secret);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hash = createHmac("sha1", key).update(message).digest();
  const offset = hash[hash.length - 1] & 0x0f;
  const binary = (hash.readUInt32BE(offset) & 0x7fffffff) % 10 ** TOTP_DIGITS;
  return String(binary).padStart(TOTP_DIGITS, "0");
};

export const totpStep = (now = Date.now()) => Math.floor(now / 1000 / TOTP_STEP_SECONDS);

/* The code for a time (tests, and showing nothing else: the server never needs it) */
export const totpCode = (secret, now = Date.now()) => hotp(secret, totpStep(now));

const sameCode = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/* -> the step the code belongs to, or null. window: steps either side accepted for clock
   drift (1 = ±30 s). afterStep: only steps after this one (replay protection). */
export const verifyTotp = (secret, code, { window = 1, now = Date.now(), afterStep = null } = {}) => {
  const given = String(code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(given) || !secret) return null;
  const current = totpStep(now);
  for (let delta = -window; delta <= window; delta += 1) {
    const step = current + delta;
    if (afterStep !== null && afterStep !== undefined && step <= Number(afterStep)) continue;
    if (sameCode(hotp(secret, step), given)) return step;
  }
  return null;
};

/* otpauth://totp/Issuer:account?secret=…&issuer=… (Key URI format read by authenticator apps) */
export const totpUri = ({ secret, issuer, account }) => {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS)
  });
  return `otpauth://totp/${label}?${params}`;
};
