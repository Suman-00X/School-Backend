import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h } from "../helpers/harness.js";
import { codeFor, consoleCall, signInSystemAdmin } from "../helpers/platform.js";

/* AUD-036: the admin console's sign-in. A system admin can create, suspend, export and delete
   every school, so the account has a lockout counted per account (not per IP, not per
   process) and a second factor (an authenticator app, TOTP) that every system admin must use */
describe("platform: system admin sign-in has a lockout and a second factor", () => {
  const state = {};
  const password = "Guard-Pass-123";
  const email = "guard@platform.test";

  const service = async () => (await import("../../src/modules/platform/system-admins/index.js")).systemAdminService;
  /* The lockout counters of this admin (and of its email while unknown), from any address */
  const resetCounters = async () => {
    const { cache } = await import("../../src/common/cache/cache.js");
    const { systemAdminRepository } =
      await import("../../src/modules/platform/system-admins/repositories/systemAdmin.repository.js");
    const admin = await systemAdminRepository.findCredentials(email);
    const ips = ["127.0.0.1", "::ffff:127.0.0.1", "::1", "198.51.100.7"];
    for (let i = 1; i <= 10; i += 1) ips.push(`203.0.113.${i}`);
    for (const scope of ["platform", "platform-code"]) {
      const key = `auth:attempts:${scope}:${admin.id}`;
      await cache.del(key);
      for (const ip of ips) await cache.del(`${key}:ip:${ip}`);
    }
  };

  it("needs the authenticator app: a password alone never sets a session cookie", async () => {
    const first = await signInSystemAdmin({ email, password, name: "Guard Admin" });
    state.secret = first.secret;
    state.recoveryCodes = first.recoveryCodes;
    assert.equal(state.recoveryCodes.length, 10);
    assert.match(state.recoveryCodes[0], /^[a-z2-7]{5}-[a-z2-7]{5}$/);

    /* The secret is encrypted at rest; recovery codes are digests only */
    const { rows } = await h.platformPool.query(
      "SELECT totp_secret, recovery_codes, totp_enabled_at FROM platform_admins WHERE email = $1",
      [email]
    );
    assert.match(rows[0].totp_secret, /^enc:v1:/);
    assert.ok(!rows[0].totp_secret.includes(state.secret));
    assert.ok(rows[0].totp_enabled_at);
    assert.equal(rows[0].recovery_codes.length, 10);
    assert.ok(!JSON.stringify(rows[0].recovery_codes).includes(state.recoveryCodes[0].replace("-", "")));

    const login = await consoleCall("POST", "/auth/login", { body: { email, password } });
    assert.equal(login.status, 200);
    assert.equal(login.body.data.secondFactor, "TOTP");
    assert.equal(login.headers.get("set-cookie"), null, "no session after the password alone");
    assert.equal(login.body.data.enrolment, undefined, "the secret is never shown again");
    state.challenge = login.body.data.challenge;

    /* The challenge is not a session */
    const asCookie = await consoleCall("GET", "/schools", { cookie: `system_admin_session=${state.challenge}` });
    assert.equal(asCookie.status, 401);

    const wrongCode = await consoleCall("POST", "/auth/login/verify", {
      body: { challenge: state.challenge, code: "000000" }
    });
    assert.equal(wrongCode.status, 401);
    assert.equal(wrongCode.headers.get("set-cookie"), null);

    const ok = await consoleCall("POST", "/auth/login/verify", {
      body: { challenge: state.challenge, code: await codeFor(state.secret, 1) }
    });
    assert.equal(ok.status, 201);
    assert.match(ok.headers.get("set-cookie"), /^system_admin_session=/);
    state.cookie = ok.headers.get("set-cookie").split(";")[0];
    state.usedCode = await codeFor(state.secret, 1);

    const me = await consoleCall("GET", "/auth/me", { cookie: state.cookie });
    assert.equal(me.body.data.recoveryCodesLeft, 10);
    assert.ok(me.body.data.twoFactorEnabledAt);
  });

  it("accepts each authenticator code once", async () => {
    const login = await consoleCall("POST", "/auth/login", { body: { email, password } });
    const replay = await consoleCall("POST", "/auth/login/verify", {
      body: { challenge: login.body.data.challenge, code: state.usedCode }
    });
    assert.equal(replay.status, 401, "the code used a moment ago is refused");
  });

  it("lets a recovery code in once, and new codes replace the old ones", async () => {
    await resetCounters();
    const login = await consoleCall("POST", "/auth/login", { body: { email, password } });
    const [code] = state.recoveryCodes;
    const used = await consoleCall("POST", "/auth/login/verify", {
      body: { challenge: login.body.data.challenge, recoveryCode: code.toUpperCase() }
    });
    assert.equal(used.status, 201);
    assert.equal(used.body.data.recoveryCodesLeft, 9);
    const again = await consoleCall("POST", "/auth/login/verify", {
      body: { challenge: login.body.data.challenge, recoveryCode: code }
    });
    assert.equal(again.status, 401);

    const cookie = used.headers.get("set-cookie").split(";")[0];
    /* A test cannot wait for the next 30-second step: forget the step used above */
    await h.platformPool.query("UPDATE platform_admins SET totp_last_step = NULL WHERE email = $1", [email]);
    const fresh = await consoleCall("POST", "/auth/recovery-codes", {
      cookie,
      body: { code: await codeFor(state.secret) }
    });
    assert.equal(fresh.status, 201);
    assert.equal(fresh.body.data.recoveryCodes.length, 10);
    const old = await consoleCall("POST", "/auth/login/verify", {
      body: { challenge: login.body.data.challenge, recoveryCode: state.recoveryCodes[1] }
    });
    assert.equal(old.status, 401, "the old codes stopped working");
  });

  it("refuses an existing session of an admin without an authenticator app", async () => {
    const svc = await service();
    await svc.resetTwoFactor(email);
    const me = await consoleCall("GET", "/auth/me", { cookie: state.cookie });
    assert.equal(me.status, 401, "a reset ends every session");
    const login = await consoleCall("POST", "/auth/login", { body: { email, password } });
    assert.equal(login.body.data.secondFactor, "ENROL", "the next sign-in sets up a new app");
    const enrolled = await consoleCall("POST", "/auth/totp/enrolment", {
      body: { challenge: login.body.data.challenge, code: await codeFor(login.body.data.enrolment.secret) }
    });
    assert.equal(enrolled.status, 201);
    state.secret = login.body.data.enrolment.secret;
  });

  it("locks the account after five wrong passwords, whatever the email's spacing or capitals", async () => {
    await resetCounters();
    const variants = [email, ` ${email}`, `${email} `, email.toUpperCase(), `  ${email}`];
    for (const variant of variants) {
      const res = await consoleCall("POST", "/auth/login", { body: { email: variant, password: "wrong-password" } });
      assert.equal(res.status, 401, variant);
    }
    const locked = await consoleCall("POST", "/auth/login", { body: { email, password } });
    assert.equal(locked.status, 429, "locked: even the right password is refused for now");
    assert.match(locked.body.message, /locked for \d+ minute/);
  });

  it("counts per account across IPs and API processes (the shared cache), not per address", async () => {
    await resetCounters();
    const svc = await service();
    /* Ten wrong passwords from ten addresses: each address stays under its own limit... */
    for (let i = 0; i < 10; i += 1) {
      await assert.rejects(
        svc.login({ email, password: "wrong-password" }, { ipAddress: `203.0.113.${i + 1}` }),
        error => error.status === 401
      );
    }
    /* ...but the account is locked from anywhere, a new address included */
    await assert.rejects(svc.login({ email, password }, { ipAddress: "198.51.100.7" }), error => error.status === 429);
    /* The counters are in the cache every instance shares (Redis in production) */
    const { cache } = await import("../../src/common/cache/cache.js");
    const { systemAdminRepository } =
      await import("../../src/modules/platform/system-admins/repositories/systemAdmin.repository.js");
    const admin = await systemAdminRepository.findCredentials(email);
    const counted = await cache.increment(`auth:attempts:platform:${admin.id}`, 60);
    assert.ok(counted.value > 10, "counted under the account id");
  });

  it("locks wrong authenticator codes too", async () => {
    await resetCounters();
    const login = await consoleCall("POST", "/auth/login", { body: { email, password } });
    const { challenge } = login.body.data;
    for (let i = 0; i < 5; i += 1) {
      const res = await consoleCall("POST", "/auth/login/verify", { body: { challenge, code: "123456" } });
      assert.equal(res.status, 401);
    }
    const locked = await consoleCall("POST", "/auth/login/verify", {
      body: { challenge, code: await codeFor(state.secret, 3) }
    });
    assert.equal(locked.status, 429);
    await resetCounters();
  });
});
