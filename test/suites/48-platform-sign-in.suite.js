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

/* AUD-165, AUD-166, AUD-167: the console's session has its own signing key, an idle limit
   and rotation; the CLI never quietly switches a disabled admin back on */
describe("platform: the console session's key, lifetime and the admin CLI", () => {
  const email = "keeper@platform.test";
  const password = "Keeper-Pass-123";
  const state = {};
  const sessionOf = async () => {
    const jwt = (await import("jsonwebtoken")).default;
    const env = (await import("../../src/common/config/env.config.js")).default;
    return { jwt, env };
  };

  it("sets an httpOnly, SameSite=Strict cookie for /api/v1/platform, signed with its own key", async () => {
    const signed = await signInSystemAdmin({ email, password, name: "Key Keeper" });
    Object.assign(state, signed);
    const { jwt, env } = await sessionOf();
    assert.notEqual(env.platform.jwtSecret, env.jwtSecret, "never the school key");
    const token = decodeURIComponent(state.cookie.split("=")[1]);
    assert.throws(() => jwt.verify(token, env.jwtSecret), "a school key cannot read it");
    assert.equal(jwt.verify(token, env.platform.jwtSecret).typ, "platform");

    /* A token signed with the school key opens nothing here */
    const now = Date.now();
    const forged = jwt.sign(
      { systemAdminId: state.admin.id, typ: "platform", iatMs: now, seenMs: now },
      env.jwtSecret,
      { algorithm: "HS256", expiresIn: 3600 }
    );
    const refused = await consoleCall("GET", "/auth/me", { cookie: `system_admin_session=${forged}` });
    assert.equal(refused.status, 401);
  });

  it("signs out after the idle limit, and renews the cookie while in use", async () => {
    const { jwt, env } = await sessionOf();
    const issued = (seenAgoMs, startedAgoMs = seenAgoMs) =>
      `system_admin_session=${jwt.sign(
        {
          systemAdminId: state.admin.id,
          typ: "platform",
          iatMs: Date.now() - startedAgoMs,
          seenMs: Date.now() - seenAgoMs
        },
        env.platform.jwtSecret,
        { algorithm: "HS256", expiresIn: 3600 }
      )}`;

    const idle = await consoleCall("GET", "/auth/me", { cookie: issued(31 * 60_000) });
    assert.equal(idle.status, 401);
    assert.equal(idle.body.message, "You were signed out after 30 minutes without activity. Please sign in again.");

    /* Two minutes since the last token: a new one, the same session (start time kept) */
    const used = await consoleCall("GET", "/auth/me", { cookie: issued(2 * 60_000, 60 * 60_000) });
    assert.equal(used.status, 200);
    const renewed = used.headers.get("set-cookie");
    assert.match(renewed, /^system_admin_session=/);
    assert.match(renewed, /HttpOnly/i);
    assert.match(renewed, /SameSite=Strict/i);
    assert.match(renewed, /Path=\/api\/v1\/platform/);
    const payload = jwt.verify(decodeURIComponent(renewed.split(";")[0].split("=")[1]), env.platform.jwtSecret);
    assert.ok(Date.now() - payload.seenMs < 5_000);
    assert.ok(Math.abs(Date.now() - 60 * 60_000 - payload.iatMs) < 5_000, "the session's start is kept");

    /* A fresh token is not renewed on every request */
    const fresh = await consoleCall("GET", "/auth/me", { cookie: state.cookie });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.get("set-cookie"), null);
  });

  it("refuses to give a disabled admin a new password unless asked to enable them", async () => {
    const { systemAdminService } = await import("../../src/modules/platform/system-admins/index.js");
    await systemAdminService.disable(email);
    await assert.rejects(systemAdminService.setPassword(email, "Another-Pass-123"), error => {
      assert.equal(error.status, 422);
      assert.match(error.message, /disabled\. Run again with --enable/);
      return true;
    });
    const { rows } = await h.platformPool.query("SELECT status FROM platform_admins WHERE email = $1", [email]);
    assert.equal(rows[0].status, "DISABLED", "still disabled");

    const enabled = await systemAdminService.setPassword(email, "Another-Pass-123", { enable: true });
    assert.equal(enabled.reEnabled, true);
    const again = await systemAdminService.setPassword(email, "Third-Pass-123");
    assert.equal(again.reEnabled, false, "an active admin just gets the new password");
  });
});
