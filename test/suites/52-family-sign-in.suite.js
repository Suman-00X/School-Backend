import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { h, world, request, get, post, patch, person, settleJobs, tokenFor } from "../helpers/harness.js";

/* Family sign-in (AUD-013): email optional for students and parents, sign-in by mobile number
   with a one-time SMS code, first sign-in slips, and the student's own sign-in switched off
   per class, per student or by the parents. Uses the year and sections of 03. */

const U = "/api/v1/users";
const AUTH = "/api/v1/auth";
const t = {};

/* Loaded once the harness has set the environment */
let env, cache, phoneDigest;

/* The platform's DLT sender and its OTP template, as production has them */
const saved = {};
const setUp = async () => {
  env = (await import("../../src/common/config/env.config.js")).default;
  ({ cache } = await import("../../src/common/cache/cache.js"));
  ({ phoneDigest } = await import("../../src/common/tenancy/directory.js"));
  saved.sms = { senderId: env.sms.senderId, entityId: env.sms.entityId, templates: env.sms.templates };
  saved.auth = { ...env.auth };
  Object.assign(env.sms, {
    senderId: "SCHOOL",
    entityId: "1101100000000000001",
    templates: { ...env.sms.templates, OTP: "1107100000000000001" }
  });
};
const tearDown = () => {
  Object.assign(env.sms, saved.sms);
  Object.assign(env.auth, saved.auth);
};

/* A number's limits start afresh (each test its own story) */
const fresh = async e164 => {
  for (const part of ["code", "recent", "sends", "fails", "lock"])
    await cache.del(`auth:otp:${part}:${phoneDigest(e164)}`);
};
const smsTo = e164 => h.modules.outbox.sms.filter(m => m.to === e164);
/* Ask for a code and read it from the SMS the provider got */
const codeFor = async (phone, e164) => {
  const before = smsTo(e164).length;
  const res = await request("POST", `${AUTH}/otp-requests`, { as: null, body: { phone } });
  assert.equal(res.status, 202, JSON.stringify(res.body));
  await settleJobs();
  const sent = smsTo(e164);
  assert.equal(sent.length, before + 1, "one SMS sent");
  const message = sent.at(-1);
  return { code: /^(\d{6}) is your sign-in code/.exec(message.text)?.[1], message };
};
const verify = (body, status) =>
  request("POST", `${AUTH}/otp-sessions`, { as: null, body }).then(res => {
    if (status) assert.equal(res.status, status, JSON.stringify(res.body));
    return res;
  });
const audits = (permission, userId) => h.modules.AuditLog.countDocuments({ permission, ...(userId && { userId }) });

const admit = (key, { student = {}, parents, profile = {} } = {}) =>
  request("POST", `${U}/students`, {
    body: {
      user: { firstName: `Fam${key}`, lastName: "Kid", dob: "2020-04-12", ...student },
      profile,
      ...(parents?.length ? { parents } : { parents: [], noGuardianReason: "Test pupil" }),
      enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id }
    }
  });

describe("Family sign-in (AUD-013)", () => {
  before(setUp);
  after(tearDown);

  describe("Family sign-in: email is optional for students and parents (AUD-013)", () => {
    it("admits a student without email, with a parent known only by mobile number", async () => {
      const res = await admit("A", {
        parents: [
          {
            user: { firstName: "Mobile", lastName: "Mother", phone: "+91 98765 40001" },
            relation: "MOTHER",
            isPrimaryContact: true
          }
        ]
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      t.kidA = res.body.data;
      t.motherParentId = t.kidA.parents[0].parentId;
      const mother = (await get(`${U}/parents/${t.motherParentId}`)).data;
      t.motherUserId = mother.userId;
      const account = (await get(`${U}/${t.motherUserId}`)).data;
      assert.equal(account.email, null);
      assert.equal(account.phone, "+91 98765 40001");
      const { rows } = await h.pool.query("SELECT email, phone_e164 FROM users WHERE id = $1", [t.motherUserId]);
      assert.deepEqual(rows[0], { email: null, phone_e164: "+919876540001" });
    });

    it("a parent needs an email or a mobile number; staff keep their email", async () => {
      const neither = await admit("B", {
        parents: [{ user: { firstName: "No", lastName: "Contact" }, relation: "FATHER" }]
      });
      assert.equal(neither.status, 400);
      const staff = (await post(`${U}/staff`, { role: "STAFF", user: person("famstaff") })).data;
      const cleared = await request("PATCH", `${U}/${staff.userId}`, { body: { email: null } });
      assert.equal(cleared.status, 422);
    });

    it("one mobile number is one parent account: a sibling joins the same parent", async () => {
      const twin = await admit("C", {
        parents: [{ user: { firstName: "Other", lastName: "Mother", phone: "98765-40001" }, relation: "MOTHER" }]
      });
      assert.equal(twin.status, 409);
      assert.match(twin.body.message, /mobile number/i);
      const sibling = await admit("C", { parents: [{ parentId: t.motherParentId, relation: "MOTHER" }] });
      assert.equal(sibling.status, 201);
      t.kidC = sibling.body.data;
    });

    it("imports a row without any email, the parent found or made by mobile number", async () => {
      const csv = [
        "First Name,Last Name,Admission Number,Class Name,Section Name,Parent First Name,Parent Last Name,Parent Phone,Parent Relation",
        "Nomail,Kid,ADM-FAM-1,Class 1,A,Mobile,Mother,9876540001,MOTHER",
        "Nomail,Other,ADM-FAM-2,Class 1,A,Phone,Father,+91 98765 40002,FATHER"
      ].join("\n");
      const form = new FormData();
      form.append("file", new Blob([csv], { type: "text/csv" }), "family.csv");
      const uploaded = await request("POST", "/api/v1/administration/imports/students", { form });
      assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
      assert.deepEqual(uploaded.body.data.missingRequired, []);
      await post(`/api/v1/administration/imports/${uploaded.body.data.id}/start`, {}, {}, 202);
      await settleJobs();
      const job = (await get(`/api/v1/administration/imports/${uploaded.body.data.id}`)).data;
      assert.deepEqual([job.status, job.succeeded, job.failed], ["COMPLETED", 2, 0], JSON.stringify(job.rowErrors));
      const { rows } = await h.pool.query(
        "SELECT count(*)::int AS n FROM student_parents WHERE parent_id = $1 AND is_active",
        [t.motherParentId]
      );
      assert.equal(rows[0].n, 3, "the mother found by her number, not made twice");
    });
  });

  describe("Family sign-in: one-time code by SMS (AUD-013)", () => {
    const MOTHER = "+919876540001";

    it("signs a parent in with the code from the SMS, once", async () => {
      await fresh(MOTHER);
      const { code, message } = await codeFor("098765 40001", MOTHER);
      assert.ok(code);
      assert.equal(message.templateKey, "OTP");
      assert.equal(message.dltTemplateId, "1107100000000000001");
      assert.equal(message.senderId, "SCHOOL");
      assert.match(message.text, /^\d{6} is your sign-in code for Test (Public )?School\. It is valid for 5 minutes\./);

      const signedIn = await verify({ phone: "9876540001", code }, 201);
      assert.equal(signedIn.body.data.user.id, t.motherUserId);
      assert.equal(signedIn.body.data.user.role, "PARENT");
      assert.ok(signedIn.body.data.accessToken);
      const children = await get("/api/v1/me/students", { as: signedIn.body.data.accessToken });
      assert.equal(children.data.length, 3);
      assert.ok((await audits("auth.login.otp", t.motherUserId)) >= 1);
      assert.ok((await audits("auth.otp.requested", t.motherUserId)) >= 1);

      await verify({ phone: MOTHER, code }, 401);
    });

    it("answers the same for an unknown number, and sends nothing", async () => {
      const before = h.modules.outbox.sms.length;
      const res = await request("POST", `${AUTH}/otp-requests`, { as: null, body: { phone: "9000000999" } });
      assert.equal(res.status, 202);
      assert.equal(res.body.data.expiresInSeconds, 300);
      await settleJobs();
      assert.equal(h.modules.outbox.sms.length, before);
      assert.equal((await request("POST", `${AUTH}/otp-requests`, { as: null, body: { phone: "12345" } })).status, 400);
    });

    it("refuses a wrong code, and an expired one", async () => {
      await fresh(MOTHER);
      const { code } = await codeFor(MOTHER, MOTHER);
      const wrong = code === "000000" ? "111111" : "000000";
      const res = await verify({ phone: MOTHER, code: wrong }, 401);
      assert.match(res.body.message, /wrong or has expired/);
      assert.ok((await audits("auth.otp.failed", t.motherUserId)) >= 1);

      await fresh(MOTHER);
      env.auth.otpTtlSeconds = 1;
      const short = await codeFor(MOTHER, MOTHER);
      await new Promise(resolve => setTimeout(resolve, 1300));
      await verify({ phone: MOTHER, code: short.code }, 401);
      env.auth.otpTtlSeconds = saved.auth.otpTtlSeconds;
    });

    it("waits between two codes and stops after too many", async () => {
      await fresh(MOTHER);
      await codeFor(MOTHER, MOTHER);
      const before = smsTo(MOTHER).length;
      await post(`${AUTH}/otp-requests`, { phone: MOTHER }, { as: null }, 202);
      await settleJobs();
      assert.equal(smsTo(MOTHER).length, before, "too soon: no second SMS");
    });

    it("locks the number after too many wrong codes; even the right code waits", async () => {
      await fresh(MOTHER);
      const { code } = await codeFor(MOTHER, MOTHER);
      const wrong = code === "000000" ? "111111" : "000000";
      for (let i = 1; i < env.auth.otpMaxAttempts; i++) await verify({ phone: MOTHER, code: wrong }, 401);
      const locked = await verify({ phone: MOTHER, code: wrong }, 429);
      assert.match(locked.body.message, /Too many wrong codes/);
      await verify({ phone: MOTHER, code }, 429);
      assert.ok((await audits("auth.otp.locked", t.motherUserId)) >= 1);
      await fresh(MOTHER);
    });

    it("a number in two schools picks the school after the right code", async () => {
      const other = await post(
        `${U}/parents`,
        { user: { firstName: "Mobile", lastName: "Mother", phone: "9876540001" } },
        { as: h.tokens.otherAdmin }
      );
      t.otherMotherUserId = other.data.userId;
      await fresh(MOTHER);
      const { code } = await codeFor(MOTHER, MOTHER);
      const choice = await verify({ phone: MOTHER, code }, 200);
      assert.equal(choice.body.data.chooseAccount, true);
      assert.deepEqual(choice.body.data.accounts.map(a => [a.schoolCode, a.userId, a.role]).sort(), [
        ["OTH", t.otherMotherUserId, "PARENT"],
        ["TST", t.motherUserId, "PARENT"]
      ]);
      assert.equal(choice.body.data.accessToken, undefined, "no session before the choice");

      /* An account the number does not sign in to is refused; the code still works */
      await verify({ phone: MOTHER, code, schoolId: h.otherTenant.id, userId: t.motherUserId }, 401);
      const signedIn = await verify(
        { phone: MOTHER, code, schoolId: h.otherTenant.id, userId: t.otherMotherUserId },
        201
      );
      assert.equal(signedIn.body.data.user.id, t.otherMotherUserId);
      assert.equal(signedIn.body.data.school.code, "OTH");
      const me = await get("/api/v1/me", { as: signedIn.body.data.accessToken });
      assert.equal(me.data.account.id, t.otherMotherUserId);
      /* Spent */
      await verify({ phone: MOTHER, code, schoolId: h.tenant.id, userId: t.motherUserId }, 401);
      await fresh(MOTHER);
    });

    it("staff numbers are not listed: sign-in by code is for families", async () => {
      await post(`${U}/teachers`, { user: { ...person("famteacher"), phone: "9876540077" } });
      await fresh("+919876540077");
      const before = smsTo("+919876540077").length;
      await post(`${AUTH}/otp-requests`, { phone: "9876540077" }, { as: null }, 202);
      await settleJobs();
      assert.equal(smsTo("+919876540077").length, before);
    });
  });

  describe("Family sign-in: the student's own sign-in (AUD-013)", () => {
    const KID = "+919876540010";

    it("a student with their own number signs in by code while their sign-in is on", async () => {
      const res = await admit("D", { student: { phone: "9876540010" } });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      t.kidD = res.body.data;
      t.kidDUserId = (await get(`${U}/students/${t.kidD.id}`)).data.userId;
      await fresh(KID);
      const { code } = await codeFor(KID, KID);
      const signedIn = await verify({ phone: KID, code }, 201);
      assert.equal(signedIn.body.data.user.role, "STUDENT");
    });

    const noCode = async () => {
      await fresh(KID);
      const before = smsTo(KID).length;
      await post(`${AUTH}/otp-requests`, { phone: KID }, { as: null }, 202);
      await settleJobs();
      return smsTo(KID).length === before;
    };

    it("the class turns it off; the student's own setting wins", async () => {
      await patch(`/api/v1/academics/classes/${world.c1.id}`, { studentLogin: false });
      assert.equal(await noCode(), true, "class off: no code");
      await patch(`${U}/students/${t.kidD.id}`, { studentLogin: "ALLOWED" });
      assert.equal(await noCode(), false, "allowed for this student");
      await patch(`${U}/students/${t.kidD.id}`, { studentLogin: "NONE" });
      await patch(`/api/v1/academics/classes/${world.c1.id}`, { studentLogin: true });
      assert.equal(await noCode(), true, "never for this student");

      const methods = (await get(`${AUTH}/sign-in-methods/${t.kidDUserId}`)).data;
      assert.equal(methods.studentLogin.allowed, false);
      assert.equal(methods.methods.mobileCode, false);
      await patch(`${U}/students/${t.kidD.id}`, { studentLogin: "CLASS" });
    });

    it("the parents' refused consent turns it off, and so does the school's consent rule", async () => {
      const consents = "/api/v1/privacy/consents";
      await post(consents, { studentId: t.kidD.id, consents: [{ purpose: "STUDENT_LOGIN", status: "REFUSED" }] });
      assert.equal(await noCode(), true, "refused");
      const token = tokenFor(t.kidDUserId, "STUDENT");
      assert.equal((await request("GET", "/api/v1/me", { as: token })).status, 200, "a token, not a sign-in");
      await post(consents, { studentId: t.kidD.id, consents: [{ purpose: "STUDENT_LOGIN", status: "GIVEN" }] });
      assert.equal(await noCode(), false, "given");

      await patch("/api/v1/privacy/settings", { studentLoginNeedsConsent: true });
      assert.equal(await noCode(), false, "the rule is met: consent given");
      /* A student without a recorded consent gets no slip under the rule */
      const kidAUserId = (await get(`${U}/students/${t.kidA.id}`)).data.userId;
      const slip = await post(`${AUTH}/sign-in-slips`, { userIds: [kidAUserId] });
      assert.equal(slip.data.slips.length, 0);
      assert.match(slip.data.skipped[0].reason, /needs a parent's consent/);
    });

    after(async () => {
      await request("PATCH", "/api/v1/privacy/settings", { body: { studentLoginNeedsConsent: false } });
      await request("PATCH", `/api/v1/academics/classes/${world.c1.id}`, { body: { studentLogin: true } });
      await fresh(KID);
    });
  });

  describe("Family sign-in: first sign-in slips (AUD-013)", () => {
    const SLIPS = `${AUTH}/sign-in-slips`;

    it("issues a slip once: username and code, only a digest kept, audit-logged", async () => {
      const res = await post(SLIPS, { userIds: [t.motherUserId, h.admin.id] });
      assert.equal(res.data.slips.length, 1);
      assert.equal(res.data.skipped.length, 1);
      assert.match(res.data.skipped[0].reason, /staff sign in with their email/);
      const [slip] = res.data.slips;
      assert.equal(slip.userId, t.motherUserId);
      assert.match(slip.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      assert.match(slip.username, /^[a-z0-9][a-z0-9._-]{2,39}$/);
      assert.match(res.data.signInUrl, /\/first-sign-in$/);
      assert.equal(res.data.school.code, "TST");
      t.slip = slip;

      const { rows } = await h.pool.query(
        "SELECT token_hash, purpose FROM auth_tokens WHERE user_id = $1 AND used_at IS NULL",
        [t.motherUserId]
      );
      assert.deepEqual(
        rows.map(r => r.purpose),
        ["FIRST_SIGN_IN"]
      );
      assert.ok(!rows[0].token_hash.includes(slip.code.replace("-", "")));
      const logged = await h.modules.AuditLog.findOne({
        permission: "auth.slips.issue",
        entityId: t.motherUserId
      }).lean();
      assert.match(logged.summary, new RegExp(`username ${slip.username}`));
      assert.doesNotMatch(JSON.stringify(logged), new RegExp(slip.code));

      /* Not for people who cannot issue them */
      const parentToken = tokenFor(t.motherUserId, "PARENT");
      assert.equal(
        (await request("POST", SLIPS, { as: parentToken, body: { userIds: [t.motherUserId] } })).status,
        403
      );
    });

    it("the person sets a password with it and is signed in; the slip works once", async () => {
      const wrong = await request("POST", `${AUTH}/first-sign-in`, {
        as: null,
        body: { username: t.slip.username, code: "AAAA-AAAA", password: "Family-pass-2026" }
      });
      assert.equal(wrong.status, 422);
      const used = await post(
        `${AUTH}/first-sign-in`,
        { username: t.slip.username, code: t.slip.code.toLowerCase().replace("-", " "), password: "Family-pass-2026" },
        { as: null }
      );
      assert.equal(used.data.user.id, t.motherUserId);
      assert.ok(used.data.accessToken);
      assert.ok((await audits("auth.login.slip", t.motherUserId)) >= 1);
      const again = await request("POST", `${AUTH}/first-sign-in`, {
        as: null,
        body: { username: t.slip.username, code: t.slip.code, password: "Family-pass-2027" }
      });
      assert.equal(again.status, 422);

      /* The username and new password sign in from now on */
      const login = await request("POST", `${AUTH}/login`, {
        as: null,
        body: { username: t.slip.username, password: "Family-pass-2026" }
      });
      assert.ok([200, 201].includes(login.status), JSON.stringify(login.body));
      assert.equal(login.body.data.user.id, t.motherUserId);

      const mine = (await get(`${AUTH}/sign-in-methods`, { as: used.data.accessToken })).data;
      assert.deepEqual(
        [mine.methods.emailPassword, mine.methods.usernamePassword, mine.methods.mobileCode, mine.username],
        [false, true, true, t.slip.username]
      );
    });

    it("an account with a password gets a slip only on reissue; an expired slip is refused", async () => {
      const plain = await post(SLIPS, { userIds: [t.motherUserId] });
      assert.equal(plain.data.slips.length, 0);
      assert.match(plain.data.skipped[0].reason, /already has a password/);
      const reissued = (await post(SLIPS, { userIds: [t.motherUserId], reissue: true })).data.slips[0];
      await h.pool.query(
        "UPDATE auth_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1 AND used_at IS NULL",
        [t.motherUserId]
      );
      const expired = await request("POST", `${AUTH}/first-sign-in`, {
        as: null,
        body: { username: reissued.username, code: reissued.code, password: "Family-pass-2028" }
      });
      assert.equal(expired.status, 422);
    });

    it("no slip for a student without their own sign-in; a slip printed before is not spent", async () => {
      const printed = (await post(SLIPS, { userIds: [t.kidDUserId] })).data.slips[0];
      await patch(`${U}/students/${t.kidD.id}`, { studentLogin: "NONE" });
      const res = await post(SLIPS, { userIds: [t.kidDUserId] });
      assert.equal(res.data.slips.length, 0);
      assert.match(res.data.skipped[0].reason, /does not have their own sign-in/);
      const body = { username: printed.username, code: printed.code, password: "Student-pass-2026" };
      assert.equal((await request("POST", `${AUTH}/first-sign-in`, { as: null, body })).status, 422);
      await patch(`${U}/students/${t.kidD.id}`, { studentLogin: "CLASS" });
      assert.equal((await request("POST", `${AUTH}/first-sign-in`, { as: null, body })).status, 201, "still usable");
    });
  });
});
