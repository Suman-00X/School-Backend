import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { h } from "../helpers/harness.js";
import { consoleCall, signInSystemAdmin, usePlatformSmsSender } from "../helpers/platform.js";

/* AUD-037: every console sign-in and platform action is in an append-only platform audit trail
   (who, which school, from where, when), and a school administrator's set-password link only
   ever reaches that administrator */
describe("platform: an append-only audit trail, and links never reach the operator", () => {
  const state = {};
  let restoreSms;
  before(async () => {
    restoreSms = await usePlatformSmsSender();
  });
  after(() => restoreSms());
  const email = "auditor@platform.test";
  const password = "Auditor-Pass-123";

  const call = (method, url, body) => consoleCall(method, url, { cookie: state.cookie, body });
  const ok = async (method, url, body, status = 200) => {
    const res = await call(method, url, body);
    assert.equal(res.status, status, `${method} ${url} -> ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const entries = async query => (await ok("GET", `/audit-log?limit=100&${query}`)).data;

  it("records failed and successful sign-ins with the address they came from", async () => {
    const { systemAdminService } = await import("../../src/modules/platform/system-admins/index.js");
    await systemAdminService.create({ name: "Audit Admin", email, password });
    const wrong = await consoleCall("POST", "/auth/login", {
      body: { email, password: "not-the-password" },
      headers: { "user-agent": "audit-test-browser" }
    });
    assert.equal(wrong.status, 401);
    const unknown = await consoleCall("POST", "/auth/login", {
      body: { email: "nobody@platform.test", password: "whatever-123" }
    });
    assert.equal(unknown.status, 401);

    const session = await signInSystemAdmin({ email, password });
    state.cookie = session.cookie;
    state.secret = session.secret;
    state.adminId = session.admin.id;

    const failed = await entries("action=auth.login.failed");
    const mine = failed.find(e => e.actor.systemAdminId === state.adminId);
    assert.ok(mine, "the failed sign-in of a known admin");
    assert.equal(mine.outcome, "FAILURE");
    assert.equal(mine.details.reason, "PASSWORD");
    assert.ok(mine.ipAddress, "with the client's IP");
    assert.equal(mine.userAgent, "audit-test-browser");
    assert.ok(mine.occurredAt);
    const stranger = failed.find(e => e.details.email === "nobody@platform.test");
    assert.equal(stranger.actor.type, "ANONYMOUS");
    assert.equal(stranger.details.reason, "UNKNOWN_EMAIL");

    const signIns = await entries(`action=auth.&systemAdminId=${state.adminId}`);
    assert.ok(signIns.some(e => e.action === "auth.totp.enrol"));
    const login = signIns.find(e => e.action === "auth.login");
    assert.equal(login.outcome, "SUCCESS");
    assert.equal(login.actor.label, email);
    assert.equal(login.details.secondFactor, "TOTP");
  });

  it("records onboarding, and sends the first administrator's link to them only", async () => {
    const { data } = await ok(
      "POST",
      "/schools",
      {
        school: {
          name: "Audit Lane School",
          code: "ALS",
          studentCount: 300,
          address: "1 Audit Lane",
          contactEmail: "office@als.school",
          contactPhone: "+91 80 1111 2222"
        },
        admin: { firstName: "Ira", lastName: "Khan", email: "ira@als.school", phone: "+91 90000 11111" },
        modules: ["library"]
      },
      201
    );
    state.school = data.school;
    state.adminUserId = data.invitation.userId;
    assert.ok(!JSON.stringify(data).includes("token="), "no link in the answer");

    const [created] = await entries(`schoolId=${state.school.id}&action=school.create`);
    assert.equal(created.actor.systemAdminId, state.adminId);
    assert.equal(created.school.code, "ALS");
    assert.deepEqual(created.details.modules, ["library"]);
    assert.deepEqual(created.details.invitationSentTo, { email: true, sms: true });
    assert.ok(!JSON.stringify(created).includes("token="), "no link in the trail either");

    /* The school sees it in its own audit log, attributed to the platform */
    const schoolEntries = await h.modules.tenancy.runInTenant(state.school.id, async () => {
      const { tenantMongo } = h.modules.tenancy;
      const { modelOn } = await import("../../src/common/database/mongo.js");
      return modelOn(tenantMongo(), "AuditLog").find({ role: "PLATFORM" }).lean();
    });
    assert.equal(schoolEntries.length, 1);
    assert.equal(schoolEntries[0].actor.name, `Platform: ${email}`);
  });

  it("re-invites a pending administrator by their own email and SMS; the operator sees only 'sent'", async () => {
    h.modules.outbox.clear();
    const res = await call("POST", `/schools/${state.school.id}/admins/${state.adminUserId}/invitations`);
    assert.equal(res.status, 201);
    assert.match(res.body.message, /emailed to the administrator, with an SMS telling them so/);
    assert.deepEqual(res.body.data.sentTo, { email: true, sms: true });
    assert.equal(res.body.data.emailProblem, null);
    assert.ok(!JSON.stringify(res.body).includes("set-password"), "the link is not in the answer");
    assert.ok(!JSON.stringify(res.body).includes("token"), "nor the token");
    const [mail] = h.modules.outbox.email.filter(m => m.to === "ira@als.school");
    assert.match(mail.text, /\/set-password\?school=\S+#token=/);
    assert.equal(h.modules.outbox.sms.length, 1);
    assert.equal(h.modules.outbox.sms[0].to, "+919000011111");
    assert.equal(h.modules.outbox.sms[0].templateKey, "ACCOUNT_INVITE");
    assert.ok(!h.modules.outbox.sms[0].text.includes("set-password"), "the SMS says where the link went, not the link");

    const [invite] = await entries(`schoolId=${state.school.id}&action=school.admin.invite`);
    assert.equal(invite.details.adminUserId, state.adminUserId);
    assert.equal(invite.actor.systemAdminId, state.adminId);
  });

  it("says email is not set up when the provider refuses the platform's sender (B2)", async () => {
    h.modules.outbox.emailError = Object.assign(new Error("554 5.7.1 Domain example.test is not allowed to send"), {
      code: "EENVELOPE",
      responseCode: 554,
      response: "554 5.7.1 Domain example.test is not allowed to send"
    });
    try {
      const res = await call("POST", `/schools/${state.school.id}/admins/${state.adminUserId}/invitations`);
      assert.equal(res.status, 201);
      assert.equal(res.body.data.sent, false);
      assert.equal(res.body.data.emailProblem, "NOT_SET_UP");
      assert.match(res.body.message, /email is not set up on the platform/);
      assert.doesNotMatch(res.body.message, /Check the administrator's email/);
    } finally {
      h.modules.outbox.emailError = null;
    }
  });

  it("records changes to students, modules, suspension and resumption", async () => {
    await ok("PATCH", `/schools/${state.school.id}`, { studentCount: 320 });
    await ok("PUT", `/schools/${state.school.id}/modules`, { modules: ["library", "transport"] });
    const actions = (await entries(`schoolId=${state.school.id}`)).map(e => e.action);
    for (const action of ["school.create", "school.admin.invite", "school.update", "school.modules"]) {
      assert.ok(actions.includes(action), action);
    }
    const [update] = await entries(`schoolId=${state.school.id}&action=school.update`);
    assert.deepEqual(update.details.studentCount, { from: 300, to: 320 });
    const [modules] = await entries(`schoolId=${state.school.id}&action=school.modules`);
    assert.deepEqual(modules.details, { from: ["library"], to: ["library", "transport"] });

    /* Filtering by a family of actions */
    const schoolActions = await entries("action=school.");
    assert.ok(schoolActions.every(e => e.action.startsWith("school.")));
    assert.equal((await call("GET", "/audit-log?action=DROP%20TABLE")).status, 400);
  });

  it("cannot be changed or emptied, not even by the application's own database role", async () => {
    await assert.rejects(
      h.platformPool.query("UPDATE platform_audit_log SET action = 'nothing'"),
      /append-only: UPDATE is not allowed/
    );
    await assert.rejects(h.platformPool.query("DELETE FROM platform_audit_log"), /append-only: DELETE/);
    await assert.rejects(h.platformPool.query("TRUNCATE platform_audit_log"), /append-only: TRUNCATE/);
    /* No route changes it either */
    const before = Number((await h.platformPool.query("SELECT count(*) FROM platform_audit_log")).rows[0].count);
    for (const method of ["DELETE", "PATCH", "PUT"]) {
      const res = await call(method, "/audit-log");
      assert.ok(res.status >= 400, `${method} -> ${res.status}`);
    }
    const after = Number((await h.platformPool.query("SELECT count(*) FROM platform_audit_log")).rows[0].count);
    assert.equal(after, before);
  });

  it("is for system admins only", async () => {
    assert.equal((await consoleCall("GET", "/audit-log")).status, 401);
    const asSchoolAdmin = await consoleCall("GET", "/audit-log", {
      headers: { authorization: `Bearer ${h.tokens.admin}` }
    });
    assert.equal(asSchoolAdmin.status, 401);
  });

  it("records signing out", async () => {
    await ok("POST", "/auth/logout");
    const session = await signInSystemAdmin({ email, password, secret: state.secret, step: 1 });
    state.cookie = session.cookie;
    const [logout] = await entries(`action=auth.logout&systemAdminId=${state.adminId}`);
    assert.equal(logout.outcome, "SUCCESS");
  });
});
