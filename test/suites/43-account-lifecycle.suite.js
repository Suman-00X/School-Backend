import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, call, get, post, del, person, tokenFor } from "../helpers/harness.js";

/* AUD-015 (AR-C2A-3): an administrator changes an employee's role, sees deactivated accounts
   and restores one; an email held by a deactivated account is offered for restore */

const U = "/api/v1/users";
const AUTH = "/api/v1/auth";
const PASSWORD = "Lifecycle2026";

const lastEmailTo = address => h.modules.outbox.email.filter(m => m.to === address).at(-1);
/* Links carry the token in the fragment (#token=, AUD-125) */
const tokenIn = message => {
  const url = new URL(/https?:\/\/\S+/.exec(message.text)[0]);
  return new URLSearchParams(url.hash.slice(1)).get("token");
};
const login = email => request("POST", `${AUTH}/login`, { as: null, body: { email, password: PASSWORD } });
const as = token => ({ as: token });
const put = (url, body, options = {}, status = 200) => call("PUT", url, { ...options, body }, status);

/* A staff account with a password set through its invitation */
const staffAccount = async (key, role = "STAFF") => {
  const created = await post(`${U}/staff`, { role, user: person(key) });
  await post(`${AUTH}/invitations`, { userIds: [created.data.userId] }, {}, 200);
  const set = await request("POST", `${AUTH}/password-resets`, {
    as: null,
    body: { token: tokenIn(lastEmailTo(`${key}@test.school`)), password: PASSWORD }
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  return created.data;
};

const t = {};

describe("account lifecycle: deactivated accounts", () => {
  it("lists deactivated accounts, offers restore for their email, and restores one", async () => {
    t.leaver = await staffAccount("lcleaver");
    await del(`${U}/${t.leaver.userId}`);

    const inactive = await get(`${U}?status=INACTIVE&limit=100`);
    const row = inactive.data.find(u => u.id === t.leaver.userId);
    assert.ok(row, "the deactivated account is listed");
    assert.equal(row.isActive, false);
    assert.equal(row.passwordHash, undefined);
    assert.ok(!(await get(`${U}?limit=100`)).data.some(u => u.id === t.leaver.userId), "not among active accounts");
    assert.equal((await get(`${U}/${t.leaver.userId}`)).data.isActive, false, "readable by id");
    assert.equal((await login("lcleaver@test.school")).status, 401, "cannot sign in");

    /* The same person again: 409 naming the account to restore, not a bare duplicate */
    const again = await request("POST", `${U}/staff`, { body: { role: "STAFF", user: person("lcleaver") } });
    assert.equal(again.status, 409);
    assert.match(again.body.message, /deactivated account/);
    assert.equal(again.body.error.details[0].reason, "DEACTIVATED_ACCOUNT");
    assert.equal(again.body.error.details[0].userId, t.leaver.userId);

    /* Only an administrator restores */
    await post(`${U}/${t.leaver.userId}/restore`, {}, as(h.tokens.principal), 403);
    const restored = await post(`${U}/${t.leaver.userId}/restore`, {}, {}, 200);
    assert.equal(restored.data.isActive, true);
    assert.equal(restored.data.status, "ACTIVE");
    assert.match(restored.message, /active again/);
    assert.equal((await login("lcleaver@test.school")).status, 201, "signs in again with the old password");
    assert.ok(!(await get(`${U}?status=INACTIVE&limit=100`)).data.some(u => u.id === t.leaver.userId));
    await post(`${U}/${t.leaver.userId}/restore`, {}, {}, 422);
    await post(`${U}/${crypto.randomUUID()}/restore`, {}, {}, 404);
  });
});

describe("account lifecycle: role changes", () => {
  it("moves an employee between staff roles and ends their live tokens", async () => {
    const clerk = await staffAccount("lcclerk");
    const oldToken = tokenFor(clerk.userId, "STAFF");
    assert.equal((await request("GET", `${U}/students?limit=1`, as(oldToken))).status, 200);

    await put(`${U}/${clerk.userId}/role`, { role: "ACCOUNTANT" }, as(h.tokens.principal), 403);
    const changed = await put(`${U}/${clerk.userId}/role`, { role: "ACCOUNTANT" });
    assert.equal(changed.data.role, "ACCOUNTANT");
    assert.equal(changed.data.previousRole, "STAFF");
    assert.equal(changed.message, "Flcclerk Llcclerk's role changed from STAFF to ACCOUNTANT");

    assert.equal((await request("GET", `${U}/students?limit=1`, as(oldToken))).status, 401, "old token ended");
    const signedIn = await login("lcclerk@test.school");
    assert.equal(signedIn.status, 201);
    assert.equal(signedIn.body.data.user.role, "ACCOUNTANT");
    const fresh = signedIn.body.data.accessToken;
    assert.equal((await request("GET", "/api/v1/finance/ledger/accounts", as(fresh))).status, 200);

    /* The audit trail keeps both roles */
    for (let i = 0; i < 50; i++) {
      const entry = await h.modules.AuditLog.findOne({
        entityId: clerk.userId,
        permission: "users.accounts.changeRole"
      }).lean();
      if (entry) {
        assert.match(entry.summary, /from STAFF to ACCOUNTANT/);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail("no audit entry for the role change");
  });

  it("refuses own role, students, parents, and a teacher who still has classes", async () => {
    await put(`${U}/${h.admin.id}/role`, { role: "STAFF" }, {}, 422);
    const student = await request("PUT", `${U}/${world.s1.userId}/role`, { body: { role: "STAFF" } });
    assert.equal(student.status, 422);
    assert.match(student.body.message, /Students and parents keep their role/);
    await put(`${U}/${world.office.userId}/role`, { role: "PARENT" }, {}, 422);
    await put(`${U}/${world.office.userId}/role`, { role: "STAFF" }, {}, 422);

    const teacher = await request("PUT", `${U}/${world.teacher.userId}/role`, { body: { role: "PRINCIPAL" } });
    assert.equal(teacher.status, 422);
    assert.match(teacher.body.message, /Hand over this teacher's duties first/);
  });

  it("a teacher without classes becomes office staff, and back, keeping both profiles", async () => {
    const created = await post(`${U}/teachers`, {
      user: person("lcteacher"),
      profile: { qualification: "B.Ed", joiningDate: "2024-06-01" }
    });
    const userId = created.data.userId;

    const toStaff = await put(`${U}/${userId}/role`, { role: "STAFF" });
    assert.equal(toStaff.data.profile, "staff profile created");
    const staff = (await get(`${U}/staff?limit=100`)).data.find(s => s.userId === userId);
    assert.ok(staff, "listed among staff");
    assert.equal(staff.qualification, "B.Ed");
    assert.match(staff.employeeCode, /^STF24-/);
    assert.ok(!(await get(`${U}/teachers?limit=100`)).data.some(x => x.userId === userId), "no longer a teacher");

    const back = await put(`${U}/${userId}/role`, { role: "TEACHER" });
    assert.equal(back.data.profile, "kept", "the earlier teacher profile is used again");
    assert.ok((await get(`${U}/teachers?limit=100`)).data.some(x => x.id === created.data.id));
    assert.ok(!(await get(`${U}/staff?limit=100`)).data.some(s => s.userId === userId), "no longer staff");

    const officeToTeacher = await staffAccount("lcoffice2");
    const becameTeacher = await put(`${U}/${officeToTeacher.userId}/role`, { role: "TEACHER" });
    assert.equal(becameTeacher.data.profile, "teacher profile created");
    assert.ok((await get(`${U}/teachers?limit=100`)).data.some(x => x.userId === officeToTeacher.userId));
  });

  it("says whether an account has a password, also one stored when it was seeded or imported", async () => {
    const invited = await staffAccount("lcpwinvited");
    const seeded = (await post(`${U}/staff`, { role: "STAFF", user: person("lcpwseeded") })).data;
    const none = (await post(`${U}/staff`, { role: "STAFF", user: person("lcpwnone") })).data;
    /* A seeder or import writes the hash directly, without password_changed_at */
    await h.pool.query("UPDATE users SET password_hash = 'scrypt$seeded' WHERE id = $1", [seeded.userId]);

    const rows = (await get(`${U}?search=lcpw&limit=100`)).data;
    const flag = id => rows.find(u => u.id === id)?.hasPassword;
    assert.equal(flag(invited.userId), true);
    assert.equal(flag(seeded.userId), true);
    assert.equal(flag(none.userId), false);
    assert.ok(rows.every(u => !("passwordHash" in u)));
    const one = (await get(`${U}/${seeded.userId}`)).data;
    assert.equal(one.hasPassword, true);
    assert.equal(one.passwordChangedAt, null);
    assert.equal((await get(`${U}/${none.userId}`)).data.hasPassword, false);
  });
});
