import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { h, get, post, request } from "../helpers/harness.js";
import { codeFor, usePlatformSmsSender } from "../helpers/platform.js";

/* The admin console: system admins (who own the platform) onboard schools with their first
   administrator, the number of students and the modules the school uses; a school sees and
   uses only its switched-on modules */
describe("platform: the admin console onboards schools with modules", () => {
  const state = {};
  let restoreSms;
  before(async () => {
    restoreSms = await usePlatformSmsSender();
  });
  after(() => restoreSms());
  /* The schools this suite knows (earlier suites add others) */
  const ours = code => ["GVS", "HTA", "OTH", "TST"].includes(code);
  const lastEmailTo = address => h.modules.outbox.email.filter(m => m.to === address).at(-1);

  /* A browser call: the session cookie, and the header every change must carry */
  const consoleCall = (method, url, { body, cookie = state.cookie, xhr = true } = {}) =>
    request(method, `/api/v1/platform${url}`, {
      as: null,
      body,
      headers: { ...(cookie && { cookie }), ...(xhr && { "x-requested-with": "XMLHttpRequest" }) }
    });
  const ok = async (method, url, options, status = 200) => {
    const res = await consoleCall(method, url, options);
    assert.equal(res.status, status, `${method} ${url} -> ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  };

  const onboarding = (overrides = {}) => ({
    school: {
      name: "Green Valley School",
      code: "gvs",
      studentCount: 850,
      address: "12 Lake Road, Pune",
      contactEmail: "office@gvs.school",
      contactPhone: "+91 20 1234 5678",
      timezone: "Asia/Kolkata",
      currency: "INR",
      country: "IN",
      ...overrides.school
    },
    admin: {
      firstName: "Asha",
      lastName: "Rao",
      email: "Principal@GVS.school",
      phone: "+91 98765 43210",
      ...overrides.admin
    },
    modules: overrides.modules ?? ["library", "finance"]
  });

  it("signs a system admin in with an httpOnly session cookie, never a token in the answer", async () => {
    const { systemAdminService } = await import("../../src/modules/platform/system-admins/index.js");
    await systemAdminService.create({
      name: "Platform Owner",
      email: "owner@platform.test",
      password: "Owner-Pass-12"
    });

    const wrong = await consoleCall("POST", "/auth/login", {
      body: { email: "owner@platform.test", password: "nope" }
    });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.message, "The email or password is incorrect");

    /* Another site cannot sign a browser in: the XHR header is required */
    const forged = await consoleCall("POST", "/auth/login", {
      xhr: false,
      body: { email: "owner@platform.test", password: "Owner-Pass-12" }
    });
    assert.equal(forged.status, 403);

    /* The password alone starts no session: an authenticator app is set up first */
    const login = await consoleCall("POST", "/auth/login", {
      body: { email: "OWNER@platform.test", password: "Owner-Pass-12" }
    });
    assert.equal(login.status, 200);
    assert.equal(login.headers.get("set-cookie"), null);
    assert.equal(login.body.data.secondFactor, "ENROL");
    const { challenge, enrolment } = login.body.data;
    /* U15: the setup link also comes as a QR code to scan */
    assert.match(enrolment.qrCode, /^data:image\/svg\+xml;base64,/);
    assert.match(Buffer.from(enrolment.qrCode.split(",")[1], "base64").toString(), /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
    const res = await consoleCall("POST", "/auth/totp/enrolment", {
      body: { challenge, code: await codeFor(enrolment.secret) }
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.systemAdmin.email, "owner@platform.test");
    assert.ok(!JSON.stringify(res.body).includes("eyJ"), "no token in the body");
    const setCookie = res.headers.get("set-cookie");
    assert.match(setCookie, /^system_admin_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.match(setCookie, /Path=\/api\/v1\/platform/);
    state.cookie = setCookie.split(";")[0];

    const me = await ok("GET", "/auth/me");
    assert.equal(me.data.name, "Platform Owner");
  });

  it("keeps system admin sessions and school tokens apart", async () => {
    assert.equal((await consoleCall("GET", "/schools", { cookie: null })).status, 401);
    /* A school administrator's token opens nothing on the platform... */
    assert.equal((await request("GET", "/api/v1/platform/schools", { as: h.tokens.admin })).status, 401);
    /* ...and the console cookie opens nothing in a school */
    const school = await request("GET", "/api/v1/academics/academic-years", {
      as: null,
      headers: { cookie: state.cookie }
    });
    assert.equal(school.status, 401);
    /* A change without the XHR header is refused even with the cookie */
    assert.equal((await consoleCall("POST", "/schools", { xhr: false, body: onboarding() })).status, 403);
  });

  it("lists the modules a school can be given, core ones always on", async () => {
    const { data } = await ok("GET", "/modules");
    const byKey = Object.fromEntries(data.map(m => [m.key, m]));
    assert.equal(byKey.academics.core, true);
    assert.equal(byKey.administration.core, true);
    for (const key of [
      "finance",
      "library",
      "transport",
      "hostel",
      "hr",
      "inventory",
      "communication",
      "reports",
      "files",
      "helpdesk"
    ]) {
      assert.equal(byKey[key].core, false, key);
      assert.ok(byKey[key].description);
    }
    assert.equal(byKey.privacy.core, true);
  });

  it("catalogues every module that declares permissions, so none is left on by being forgotten", async () => {
    const { listPermissions } = await import("../../src/common/auth/catalogue.js");
    const { CATALOGUED_MODULE_KEYS } =
      await import("../../src/modules/platform/shared/constants/schoolModules.constants.js");
    /* auth (sign-in, own password) belongs to every school by nature */
    const declared = new Set(listPermissions().map(p => p.module));
    declared.delete("auth");
    const missing = [...declared].filter(module => !CATALOGUED_MODULE_KEYS.includes(module));
    assert.deepEqual(missing, [], "modules missing from schoolModules.constants.js");
  });

  it("checks whether a school code is free", async () => {
    assert.equal((await ok("GET", "/schools/code-availability?code=tst")).data.available, false);
    assert.equal((await ok("GET", "/schools/code-availability?code=gvs")).data.available, true);
  });

  it("refuses unknown modules, a missing student count and missing school details", async () => {
    assert.equal((await consoleCall("POST", "/schools", { body: onboarding({ modules: ["teleport"] }) })).status, 400);
    const noCount = onboarding();
    delete noCount.school.studentCount;
    const missingCount = await consoleCall("POST", "/schools", { body: noCount });
    assert.equal(missingCount.status, 400);
    assert.ok(missingCount.body.error.details.some(d => d.field === "school.studentCount"));
    const missing = await consoleCall("POST", "/schools", {
      body: { ...onboarding(), school: { name: "No Details", code: "NOD", studentCount: 10 } }
    });
    assert.equal(missing.status, 400);
    /* U9: what the onboarding form also checks: a name of two characters or more, a real phone */
    const short = await consoleCall("POST", "/schools", {
      body: onboarding({ school: { name: "G", contactPhone: "12" } })
    });
    assert.equal(short.status, 400);
    assert.deepEqual(short.body.error.details.map(d => [d.field, d.message]).sort(), [
      ["school.contactPhone", "must be a valid phone number"],
      ["school.name", "must be at least 2 characters"]
    ]);
  });

  it("onboards a school: its databases, profile, students, modules and first administrator", async () => {
    const { data, message } = await ok("POST", "/schools", { body: onboarding() }, 201);
    const { school, invitation } = data;
    state.schoolId = school.id;
    assert.match(message, /Green Valley School is ready/);
    assert.equal(school.code, "GVS");
    assert.equal(school.status, "ACTIVE");
    assert.equal(school.studentCount, 850);
    assert.equal(school.enrolledStudents, 0);
    assert.deepEqual(school.profile, {
      address: "12 Lake Road, Pune",
      contactEmail: "office@gvs.school",
      contactPhone: "+91 20 1234 5678",
      description: null,
      timezone: "Asia/Kolkata",
      currency: "INR",
      country: "IN"
    });
    /* Core modules always, plus the chosen ones in catalogue order */
    assert.deepEqual(school.modules, [
      "academics",
      "users",
      "administration",
      "portal",
      "privacy",
      "finance",
      "library"
    ]);
    assert.equal(school.moduleStates.find(m => m.key === "transport").enabled, false);

    assert.equal(school.admins.length, 1);
    assert.equal(school.admins[0].email, "principal@gvs.school");
    assert.equal(school.admins[0].invitationPending, true);

    /* Sent to the administrator's own email and phone; the system admin never sees the link */
    assert.deepEqual(invitation.sentTo, { email: true, sms: true });
    assert.equal(invitation.sent, true);
    assert.ok(!("link" in invitation));
    assert.ok(!JSON.stringify(data).includes("set-password"), "no set-password link in the answer");
    const emailed = lastEmailTo("principal@gvs.school").text;
    const link = /(http\S+\/set-password\?token=\S+&school=GVS)/.exec(emailed)[1];
    /* The SMS is the registered template: it says where the link went, never the link */
    const texted = h.modules.outbox.sms.filter(m => m.to === "+919876543210" && m.templateKey === "ACCOUNT_INVITE");
    assert.equal(texted.length, 1, "and an SMS to the admin's phone");
    assert.match(texted[0].text, /link sent to your email/);
    assert.ok(!texted[0].text.includes("set-password"), "without the link");
    state.inviteToken = decodeURIComponent(/token=([^&]+)/.exec(link)[1]);

    const { rows } = await h.platformPool.query(
      "SELECT enabled_modules, student_count FROM platform_tenants WHERE code = 'GVS'"
    );
    assert.deepEqual(rows[0], { enabled_modules: ["finance", "library"], student_count: 850 });

    assert.equal((await consoleCall("POST", "/schools", { body: onboarding() })).status, 409);
  });

  it("lists tenants with search, status and module filters, sorting and pages", async () => {
    /* Earlier suites leave schools of their own (adoption, resumed provisioning): count from here */
    const before = (await ok("GET", "/schools?limit=1")).meta;
    await ok(
      "POST",
      "/schools",
      {
        body: onboarding({
          school: { name: "Hill Top Academy", code: "HTA", studentCount: 1200, contactEmail: "office@hta.school" },
          admin: { email: "head@hta.school" },
          modules: ["transport"]
        })
      },
      201
    );

    const search = await ok("GET", "/schools?search=green");
    assert.deepEqual(
      search.data.map(s => s.code),
      ["GVS"]
    );
    assert.equal(search.meta.total, 1);

    /* Older schools (every module) count as having the module */
    const withLibrary = await ok("GET", "/schools?module=library&sort=name&limit=100");
    assert.deepEqual(withLibrary.data.map(s => s.code).filter(ours), ["GVS", "OTH", "TST"]);
    const withTransport = await ok("GET", "/schools?module=transport&sort=name&limit=100");
    assert.deepEqual(withTransport.data.map(s => s.code).filter(ours), ["HTA", "OTH", "TST"]);

    const byStudents = await ok("GET", "/schools?sort=students&limit=2");
    assert.deepEqual(
      byStudents.data.map(s => [s.code, s.studentCount]),
      [
        ["HTA", 1200],
        ["GVS", 850]
      ]
    );
    assert.equal(byStudents.meta.total, before.total + 1);
    assert.equal(byStudents.meta.totalPages, Math.ceil((before.total + 1) / 2));
    assert.deepEqual(byStudents.meta.statusCounts, {
      ACTIVE: before.statusCounts.ACTIVE + 1,
      SUSPENDED: before.statusCounts.SUSPENDED
    });
    const page2 = await ok("GET", "/schools?sort=students&limit=2&page=2");
    assert.deepEqual(
      page2.data.map(s => s.studentCount),
      [null, null]
    );

    assert.ok(byStudents.data.every(s => !("databaseUrl" in s) && !("databaseName" in s)));
    assert.equal((await consoleCall("GET", "/schools?sort=size")).status, 400);
  });

  it("changes the number of students a school is charged for", async () => {
    const { data } = await ok("PATCH", `/schools/${state.schoolId}`, { body: { studentCount: 900 } });
    assert.equal(data.studentCount, 900);
    assert.equal((await consoleCall("PATCH", `/schools/${state.schoolId}`, { body: { studentCount: 0 } })).status, 400);
  });

  it("lets the administrator in, with only the school's modules", async () => {
    await post(
      "/api/v1/auth/password-resets",
      { token: state.inviteToken, password: "Green-Valley-1" },
      { as: null },
      200
    );
    const session = await post(
      "/api/v1/auth/login",
      { email: "principal@gvs.school", password: "Green-Valley-1" },
      { as: null }
    );
    state.adminToken = session.data.accessToken;

    const access = await get("/api/v1/administration/access/me/access", { as: state.adminToken });
    assert.deepEqual(access.data.enabledModules, ["finance", "library"]);
    const shown = access.data.modules.map(m => m.module);
    for (const module of ["academics", "users", "administration", "finance", "library"]) {
      assert.ok(shown.includes(module), module);
    }
    for (const module of ["transport", "hostel", "hr", "inventory", "communication", "reports", "files"]) {
      assert.ok(!shown.includes(module), module);
    }

    assert.equal((await request("GET", "/api/v1/library/books", { as: state.adminToken })).status, 200);
    const refused = await request("GET", "/api/v1/transport/vehicles", { as: state.adminToken });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.message, "This module is not switched on for your school");

    /* Role editors offer only the school's modules */
    const catalogue = await get("/api/v1/administration/access/permissions", { as: state.adminToken });
    assert.ok(!catalogue.data.some(m => m.module === "transport"));
  });

  it("switches modules on and off; the school follows at once", async () => {
    const { data } = await ok("PUT", `/schools/${state.schoolId}/modules`, { body: { modules: ["transport"] } });
    assert.deepEqual(data.modules, ["academics", "users", "administration", "portal", "privacy", "transport"]);

    assert.equal((await request("GET", "/api/v1/transport/vehicles", { as: state.adminToken })).status, 200);
    assert.equal((await request("GET", "/api/v1/library/books", { as: state.adminToken })).status, 403);
    /* Fee pages elsewhere (reports) belong to finance too */
    assert.equal((await request("GET", "/api/v1/reports/dashboards/fees", { as: state.adminToken })).status, 403);
    const access = await get("/api/v1/administration/access/me/access", { as: state.adminToken });
    assert.deepEqual(access.data.enabledModules, ["transport"]);

    /* An older school (every module) is unaffected */
    assert.equal((await request("GET", "/api/v1/library/books", { as: h.tokens.admin })).status, 200);
  });

  it("does not invite an administrator who already has a password", async () => {
    const detail = await ok("GET", `/schools/${state.schoolId}`);
    const [admin] = detail.data.admins;
    assert.equal(admin.invitationPending, false);
    assert.equal((await consoleCall("POST", `/schools/${state.schoolId}/admins/${admin.id}/invitations`)).status, 422);
  });

  it("suspends a school and reactivates it", async () => {
    const suspended = await ok("POST", `/schools/${state.schoolId}/suspension`, {
      body: { reason: "Contract renewal pending" }
    });
    assert.equal(suspended.data.status, "SUSPENDED");
    assert.equal(suspended.data.profile, null);
    const refused = await request("GET", "/api/v1/academics/academic-years", { as: state.adminToken });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.message, "This school's access is suspended — contact your school office.");
    assert.deepEqual((await ok("GET", "/schools?status=SUSPENDED")).data.map(s => s.code).filter(ours), ["GVS"]);

    const active = await ok("DELETE", `/schools/${state.schoolId}/suspension`);
    assert.equal(active.data.status, "ACTIVE");
    /* Sessions from before the suspension stay ended; signing in again works */
    assert.equal((await request("GET", "/api/v1/academics/academic-years", { as: state.adminToken })).status, 401);
    const session = await post(
      "/api/v1/auth/login",
      { email: "principal@gvs.school", password: "Green-Valley-1" },
      { as: null }
    );
    state.adminToken = session.data.accessToken;
    assert.equal((await request("GET", "/api/v1/academics/academic-years", { as: state.adminToken })).status, 200);
  });

  it("signing out ends the session, even for a copy of the cookie", async () => {
    const res = await consoleCall("POST", "/auth/logout");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("set-cookie"), /system_admin_session=;/);
    /* The old cookie value no longer works */
    assert.equal((await consoleCall("GET", "/auth/me")).status, 401);
  });

  it("sends a browser on the API host to the console in the web app", async () => {
    const res = await fetch(`${h.base}/adminConsole`, { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location"), /\/adminConsole$/);
  });
});
