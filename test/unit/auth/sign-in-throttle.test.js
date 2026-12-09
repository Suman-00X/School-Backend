/* Sign-in throttle (AUD-046, AUD-049) on the in-process cache: per IP and account, refusals that
   never count account-wide, a progressive delay, trusted addresses, refunds and reset.

     node --test test/unit/auth/sign-in-throttle.test.js */
import "../common/offline-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { signInThrottle, delayFor, MAX_DELAY_MS } =
  await import("../../../src/modules/auth/shared/utils/signInThrottle.util.js");
const { isCommonPassword } = await import("../../../src/modules/auth/shared/validators/password.validator.js");

const limits = { perIp: 2, fromAnywhere: 4 };
const attempt = (email, ip) => ({ tenantKey: "school-a", email, ip });
const status = promise =>
  promise.then(
    () => "ok",
    error => error.status
  );

describe("sign-in throttle", () => {
  it("waits longer past the per-IP count, up to a cap", () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5].map(n => delayFor(n, 2)),
      [0, 0, 250, 500, 1000]
    );
    assert.equal(delayFor(40, 2), MAX_DELAY_MS);
  });

  it("refuses one IP after its limit without counting the refusals account-wide", async () => {
    const email = "one-ip@school.test";
    for (let i = 0; i < 2; i++)
      assert.equal(await status(signInThrottle.claim(attempt(email, "1.1.1.1"), limits)), "ok");
    for (let i = 0; i < 10; i++)
      assert.equal(await status(signInThrottle.claim(attempt(email, "1.1.1.1"), limits)), 429);
    /* Only two counted account-wide (not twelve, over the limit of four): another address is
       still checked */
    assert.equal(await status(signInThrottle.claim(attempt(email, "2.2.2.2"), limits)), "ok");
  });

  it("locks new addresses past the account-wide limit, never a trusted one", async () => {
    const email = "trusted@school.test";
    await signInThrottle.clear(attempt(email, "9.9.9.9"));
    for (const ip of ["3.3.3.3", "4.4.4.4", "5.5.5.5", "6.6.6.6"])
      assert.equal(await status(signInThrottle.claim(attempt(email, ip), limits)), "ok");
    const refused = await signInThrottle.claim(attempt(email, "7.7.7.7"), limits).catch(error => error);
    assert.equal(refused.status, 429);
    assert.equal(refused.accountWide, true);
    assert.equal(await status(signInThrottle.claim(attempt(email, "9.9.9.9"), limits)), "ok");

    /* A password reset lifts the account-wide count */
    await signInThrottle.clearAccount({ tenantKey: "school-a", email });
    assert.equal(await status(signInThrottle.claim(attempt(email, "7.7.7.7"), limits)), "ok");
  });

  it("takes back an attempt that was not a failure", async () => {
    const email = "refund@school.test";
    for (let i = 0; i < 5; i++) {
      assert.equal(await status(signInThrottle.claim(attempt(email, "8.8.8.8"), limits)), "ok");
      await signInThrottle.refund(attempt(email, "8.8.8.8"));
    }
  });
});

describe("common passwords", () => {
  it("refuses listed passwords and listed words with only digits and symbols around them", () => {
    for (const weak of [
      "Password@123",
      "p@ssw0rd1",
      "welcome2026",
      "2026welcome",
      "India@1947",
      "qwerty123",
      "1q2w3e4r"
    ])
      assert.equal(isCommonPassword(weak), true, weak);
    for (const fine of ["Sunrise2026", "Family-pass-2026", "Correct-horse-1", "passwordpassword1"])
      assert.equal(isCommonPassword(fine), false, fine);
  });
});
