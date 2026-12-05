import assert from "node:assert/strict";
import { request } from "./harness.js";

/* The admin console from a test: browser-style calls (session cookie + the X-Requested-With
   header every change carries) and a full two-factor sign-in */

export const consoleCall = (method, url, { body, cookie, xhr = true, headers = {} } = {}) =>
  request(method, `/api/v1/platform${url}`, {
    as: null,
    body,
    headers: { ...(cookie && { cookie }), ...(xhr && { "x-requested-with": "XMLHttpRequest" }), ...headers }
  });

/* A code for the authenticator app's secret at a moment (each 30-second step is accepted once,
   so tests that sign in again move the clock on) */
export const codeFor = async (secret, offsetSteps = 0) => {
  const { totpCode } = await import("../../src/common/crypto/totp.js");
  return totpCode(secret, Date.now() + offsetSteps * 30_000);
};

/* Create (if needed) a system admin and sign in: password, then enrolment of an authenticator
   app on the first sign-in, or a code from it later.
   -> { cookie, secret, recoveryCodes, admin } */
export const signInSystemAdmin = async ({ email, password, name = "Platform Owner", secret, step = 0 }) => {
  const { systemAdminService } = await import("../../src/modules/platform/system-admins/index.js");
  const { systemAdminRepository } =
    await import("../../src/modules/platform/system-admins/repositories/systemAdmin.repository.js");
  if (!(await systemAdminRepository.findCredentials(email))) {
    await systemAdminService.create({ name, email, password });
  }
  const login = await consoleCall("POST", "/auth/login", { body: { email, password } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const { challenge, secondFactor, enrolment } = login.body.data;
  let res;
  let recoveryCodes = null;
  if (secondFactor === "ENROL") {
    secret = enrolment.secret;
    res = await consoleCall("POST", "/auth/totp/enrolment", { body: { challenge, code: await codeFor(secret) } });
    recoveryCodes = res.body?.data?.recoveryCodes ?? null;
  } else {
    assert.ok(secret, "the admin has an authenticator app: pass its secret");
    res = await consoleCall("POST", "/auth/login/verify", { body: { challenge, code: await codeFor(secret, step) } });
  }
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const cookie = res.headers.get("set-cookie").split(";")[0];
  return { cookie, secret, recoveryCodes, admin: res.body.data.systemAdmin };
};
