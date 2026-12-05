/* One-time passwords and opaque tokens (common/crypto/totp.js, tokens.js) against published
   vectors: RFC 4648 base32, RFC 4226 HOTP (appendix D), RFC 6238 TOTP SHA-1 (appendix B,
   last six digits of the eight-digit codes), the drift window, replay protection, input
   clean-up, the otpauth:// URI, and SHA-256 token digests.

     node --test test/unit/common/crypto-totp-tokens.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  TOTP_DIGITS,
  TOTP_STEP_SECONDS,
  base32Decode,
  base32Encode,
  generateTotpSecret,
  hotp,
  totpCode,
  totpStep,
  totpUri,
  verifyTotp
} from "../../../src/common/crypto/totp.js";
import { digest, randomToken } from "../../../src/common/crypto/tokens.js";

/* The RFC 4226 / 6238 SHA-1 secret: ASCII "12345678901234567890" */
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890", "ascii"));
const at = seconds => seconds * 1000;

describe("base32 (RFC 4648, no padding)", () => {
  it("encodes the RFC test vectors", () => {
    const vectors = {
      "": "",
      f: "MY",
      fo: "MZXQ",
      foo: "MZXW6",
      foob: "MZXW6YQ",
      fooba: "MZXW6YTB",
      foobar: "MZXW6YTBOI"
    };
    for (const [plain, encoded] of Object.entries(vectors)) assert.equal(base32Encode(Buffer.from(plain)), encoded);
  });

  it("encodes the RFC 6238 secret as authenticator apps show it", () => {
    assert.equal(RFC_SECRET, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });

  it("decodes what it encodes, for every byte value", () => {
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
  });

  it("decodes lower case, spaces, dashes and '=' padding as people type them", () => {
    assert.equal(base32Decode("mzxw 6ytb-oi======").toString(), "foobar");
    assert.equal(base32Decode("GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ").toString(), "12345678901234567890");
  });

  it("refuses characters outside the alphabet (0, 1, 8, 9 are not base32)", () => {
    for (const bad of ["MZXW0", "MZXW1", "MZXW8", "ABC!"]) assert.throws(() => base32Decode(bad), /Invalid base32/);
  });
});

describe("hotp (RFC 4226 appendix D)", () => {
  it("matches the ten published codes", () => {
    const expected = [
      "755224",
      "287082",
      "359152",
      "969429",
      "338314",
      "254676",
      "287922",
      "162583",
      "399871",
      "520489"
    ];
    expected.forEach((code, counter) => assert.equal(hotp(RFC_SECRET, counter), code));
  });

  it("takes a BigInt-sized counter", () => {
    assert.match(hotp(RFC_SECRET, 2 ** 40), /^\d{6}$/);
  });
});

describe("totp (RFC 6238 appendix B, SHA-1, six digits)", () => {
  const vectors = [
    [59, 1, "287082"],
    [1111111109, 37037036, "081804"],
    [1111111111, 37037037, "050471"],
    [1234567890, 41152263, "005924"],
    [2000000000, 66666666, "279037"],
    [20000000000, 666666666, "353130"]
  ];

  it("uses 30-second steps and six digits", () => {
    assert.equal(TOTP_STEP_SECONDS, 30);
    assert.equal(TOTP_DIGITS, 6);
  });

  it("computes the step for each vector time", () => {
    for (const [seconds, step] of vectors) assert.equal(totpStep(at(seconds)), step);
  });

  it("matches the published codes, keeping leading zeros", () => {
    for (const [seconds, , code] of vectors) assert.equal(totpCode(RFC_SECRET, at(seconds)), code);
  });

  it("changes code exactly at a step boundary", () => {
    assert.equal(totpStep(at(29.999)), 0);
    assert.equal(totpStep(at(30)), 1);
    assert.notEqual(totpCode(RFC_SECRET, at(29)), totpCode(RFC_SECRET, at(30)));
  });
});

describe("verifyTotp", () => {
  const now = at(1111111111); // step 37037037, code 050471

  it("returns the step of a current code", () => {
    assert.equal(verifyTotp(RFC_SECRET, "050471", { now }), 37037037);
  });

  it("accepts one step of clock drift either side by default, not two", () => {
    const previous = hotp(RFC_SECRET, 37037036);
    const next = hotp(RFC_SECRET, 37037038);
    assert.equal(verifyTotp(RFC_SECRET, previous, { now }), 37037036);
    assert.equal(verifyTotp(RFC_SECRET, next, { now }), 37037038);
    assert.equal(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, 37037035), { now }), null);
    assert.equal(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, 37037039), { now }), null);
  });

  it("with window 0 accepts only the current step", () => {
    assert.equal(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, 37037036), { now, window: 0 }), null);
    assert.equal(verifyTotp(RFC_SECRET, "050471", { now, window: 0 }), 37037037);
  });

  it("refuses a code already used (afterStep) and older ones, but takes a newer one", () => {
    assert.equal(verifyTotp(RFC_SECRET, "050471", { now, afterStep: 37037037 }), null);
    assert.equal(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, 37037036), { now, afterStep: 37037036 }), null);
    assert.equal(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, 37037038), { now, afterStep: 37037037 }), 37037038);
  });

  it("reads afterStep stored as a string (as it comes back from a database column)", () => {
    assert.equal(verifyTotp(RFC_SECRET, "050471", { now, afterStep: "37037037" }), null);
  });

  it("treats afterStep 0 as a real step, not as 'none'", () => {
    assert.equal(verifyTotp(RFC_SECRET, "287082", { now: at(59), afterStep: 0 }), 1);
    assert.equal(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, 0), { now: at(59), afterStep: 0 }), null);
  });

  it("ignores spaces inside the code ('050 471')", () => {
    assert.equal(verifyTotp(RFC_SECRET, " 050 471 ", { now }), 37037037);
  });

  it("refuses malformed codes and a missing secret", () => {
    for (const code of ["50471", "0504711", "05047a", "", null, undefined, "050-471"])
      assert.equal(verifyTotp(RFC_SECRET, code, { now }), null);
    assert.equal(verifyTotp("", "050471", { now }), null);
    assert.equal(verifyTotp(null, "050471", { now }), null);
  });

  it("accepts a numeric code only when it still has six digits", () => {
    assert.equal(verifyTotp(RFC_SECRET, 287082, { now: at(59) }), 1);
    /* 005924 as a number is 5924: the leading zeros are gone, so it is refused */
    assert.equal(verifyTotp(RFC_SECRET, 5924, { now: at(1234567890) }), null);
  });

  it("refuses a wrong code for the right time", () => {
    assert.equal(verifyTotp(RFC_SECRET, "123456", { now }), null);
  });
});

describe("generateTotpSecret / totpUri", () => {
  it("makes 32-character base32 secrets (20 random bytes), different each time", () => {
    const a = generateTotpSecret();
    const b = generateTotpSecret();
    assert.match(a, /^[A-Z2-7]{32}$/);
    assert.equal(base32Decode(a).length, 20);
    assert.notEqual(a, b);
  });

  it("builds a Key URI with an encoded label and the algorithm parameters", () => {
    const uri = totpUri({ secret: RFC_SECRET, issuer: "St. Mary's School", account: "principal@stmarys.edu.in" });
    const parsed = new URL(uri);
    assert.equal(parsed.protocol, "otpauth:");
    assert.ok(uri.startsWith("otpauth://totp/St.%20Mary's%20School:principal%40stmarys.edu.in?"));
    assert.equal(parsed.searchParams.get("secret"), RFC_SECRET);
    assert.equal(parsed.searchParams.get("issuer"), "St. Mary's School");
    assert.equal(parsed.searchParams.get("algorithm"), "SHA1");
    assert.equal(parsed.searchParams.get("digits"), "6");
    assert.equal(parsed.searchParams.get("period"), "30");
  });

  it("encodes a colon in the account so the issuer:account label stays unambiguous", () => {
    const uri = totpUri({ secret: "AAAA", issuer: "School", account: "a:b" });
    assert.ok(uri.startsWith("otpauth://totp/School:a%3Ab?"));
  });
});

describe("tokens", () => {
  it("digests with SHA-256 hex (FIPS 180-2 'abc' vector)", () => {
    assert.equal(digest("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert.equal(digest(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it("digests the string form of non-strings", () => {
    assert.equal(digest(123), digest("123"));
  });

  it("makes URL-safe random tokens of the requested strength", () => {
    const token = randomToken();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/); // 32 bytes, base64url without padding
    assert.equal(Buffer.from(token, "base64url").length, 32);
    assert.equal(randomToken(16).length, 22);
    assert.notEqual(randomToken(), randomToken());
  });
});
