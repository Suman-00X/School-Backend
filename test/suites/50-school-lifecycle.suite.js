import assert from "node:assert/strict";
import { describe, it } from "node:test";
import pg from "pg";
import { h, post, request, settleJobs } from "../helpers/harness.js";
import { consoleCall, signInSystemAdmin } from "../helpers/platform.js";

/* AUD-038: a system admin runs a school's whole life from the console, with no engineer:
   suspend (a clear message to its users, sessions ended, jobs waiting) and resume, export
   (every table, collection and file, behind a short-lived link), delete (typed confirmation,
   export first, a grace period, then a tombstone) and re-code (sign-in follows the new code) */
describe("platform: suspend, export, delete and re-code a school", () => {
  const state = {};
  const SUSPENDED = "This school's access is suspended — contact your school office.";
  const DAY = 86_400_000;

  const call = (method, url, body) => consoleCall(method, url, { cookie: state.cookie, body });
  const ok = async (method, url, body, status = 200) => {
    const res = await call(method, url, body);
    assert.equal(res.status, status, `${method} ${url} -> ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const entries = async query => (await ok("GET", `/audit-log?limit=100&${query}`)).data;
  const signIn = body => request("POST", "/api/v1/auth/login", { as: null, body });

  /* Onboard a school and let its first administrator set a password -> { school, email, password, token } */
  const onboard = async (code, name) => {
    const email = `head@${code.toLowerCase()}.school`;
    const { data } = await ok(
      "POST",
      "/schools",
      {
        school: {
          name,
          code,
          studentCount: 120,
          address: "1 School Road",
          contactEmail: `office@${code.toLowerCase()}.school`,
          contactPhone: "+91 80 4000 5000"
        },
        admin: { firstName: "Head", lastName: code, email },
        modules: ["library"]
      },
      201
    );
    const mail = h.modules.outbox.email.filter(m => m.to === email).at(-1);
    const token = decodeURIComponent(/token=([^&\s]+)/.exec(mail.text)[1]);
    const password = `${code}-Pass-2026`;
    await post("/api/v1/auth/password-resets", { token, password }, { as: null }, 200);
    const session = await signIn({ email, password });
    assert.equal(session.status, 201, JSON.stringify(session.body));
    return { school: data.school, email, password, token: session.body.data.accessToken };
  };

  it("sets up: a system admin and a school with people, an uploaded file and history", async () => {
    const session = await signInSystemAdmin({ email: "lifecycle@platform.test", password: "Lifecycle-Pass-1" });
    state.cookie = session.cookie;
    Object.assign(state, await onboard("LCS", "Lifecycle School"));

    const { db } = await import("../../src/common/database/postgres.js");
    const { sealStudent } = await import("../../src/modules/users/shared/utils/sensitiveFields.util.js");
    await h.modules.tenancy.runInTenant(state.school.id, async () => {
      const [user] = await db
        .insert(h.schema.users)
        .values({
          tenantId: state.school.id,
          firstName: "Mira",
          lastName: "Lifecycle",
          email: "mira@lcs.school",
          role: "STUDENT"
        })
        .returning();
      await db.insert(h.schema.students).values(
        sealStudent({
          tenantId: state.school.id,
          userId: user.id,
          studentCode: "LCS-001",
          admissionNumber: "A-001",
          religion: "Buddhist",
          pen: "29123456789"
        })
      );
    });
    const { storage } = await import("../../src/common/storage/storage.js");
    state.fileKey = `${state.school.id}/library/notice.txt`;
    await storage.put(state.fileKey, Buffer.from("Library closes at 4 pm"), { contentType: "text/plain" });

    const { rows } = await h.platformPool.query(
      "SELECT database_name, mongo_database_name FROM platform_tenants WHERE id = $1",
      [state.school.id]
    );
    state.databases = rows[0];
  });

  it("refuses to delete a school that is still active", async () => {
    const res = await call("POST", `/schools/${state.school.id}/deletion`, { confirmCode: "LCS" });
    assert.equal(res.status, 409);
    assert.match(res.body.message, /Suspend Lifecycle School before deleting it/);
  });

  /* Sign-in by mobile number (AUD-013): the platform's DLT sender with the OTP template, as
     production has it, for the two tests around the suspension */
  const FAMILY_PHONE = "+919876549901";
  const otp = {};
  const freshOtp = async () => {
    for (const part of ["code", "recent", "sends", "fails", "lock"])
      await otp.cache.del(`auth:otp:${part}:${otp.phoneDigest(FAMILY_PHONE)}`);
  };
  const smsToFamily = () => h.modules.outbox.sms.filter(m => m.to === FAMILY_PHONE);

  it("an active school's parent known only by mobile number gets a sign-in code", async () => {
    otp.env = (await import("../../src/common/config/env.config.js")).default;
    ({ cache: otp.cache } = await import("../../src/common/cache/cache.js"));
    ({ phoneDigest: otp.phoneDigest } = await import("../../src/common/tenancy/directory.js"));
    ({ otpService: otp.service } = await import("../../src/modules/auth/otp/services/otp.service.js"));
    otp.saved = { senderId: otp.env.sms.senderId, entityId: otp.env.sms.entityId, templates: otp.env.sms.templates };
    Object.assign(otp.env.sms, {
      senderId: "SCHOOL",
      entityId: "1101100000000000001",
      templates: { ...otp.env.sms.templates, OTP: "1107100000000000001" }
    });
    await post(
      "/api/v1/users/parents",
      { user: { firstName: "Lata", lastName: "Lifecycle", phone: "98765 49901" } },
      { as: state.token },
      201
    );
    await freshOtp();
    const res = await request("POST", "/api/v1/auth/otp-requests", { as: null, body: { phone: "9876549901" } });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    state.otpAnswer = res.body;
    await settleJobs();
    assert.equal(smsToFamily().length, 1, "one code sent");
  });

  it("suspends: users are told so on sign-in and in the app, sessions end, jobs wait", async () => {
    assert.equal(
      (await call("POST", `/schools/${state.school.id}/suspension`, {})).status,
      400,
      "a reason is required"
    );
    const { data } = await ok("POST", `/schools/${state.school.id}/suspension`, { reason: "Fees unpaid since April" });
    assert.equal(data.status, "SUSPENDED");
    assert.ok(data.suspendedAt);
    assert.equal(data.suspensionReason, "Fees unpaid since April");

    /* A token from before: the suspension message, not "signed out" */
    const inApp = await request("GET", "/api/v1/academics/academic-years", { as: state.token });
    assert.equal(inApp.status, 403);
    assert.equal(inApp.body.error.code, "SCHOOL_SUSPENDED");
    assert.equal(inApp.body.message, SUSPENDED);

    /* The right password: the message; a wrong one: the usual answer, nothing given away */
    for (const body of [
      { email: state.email, password: state.password },
      { email: state.email, password: state.password, schoolCode: "LCS" }
    ]) {
      const res = await signIn(body);
      assert.equal(res.status, 403, JSON.stringify(res.body));
      assert.equal(res.body.message, SUSPENDED);
      assert.ok(!res.body.data?.accessToken);
    }
    const wrong = await signIn({ email: state.email, password: "Not-The-Password-1", schoolCode: "LCS" });
    assert.equal(wrong.status, 401);
    assert.notEqual(wrong.body.message, SUSPENDED);

    /* Every session of the school is ended */
    const { rows } = await h.modules.tenancy.runInTenant(
      state.school.id,
      async () => {
        const { db } = await import("../../src/common/database/postgres.js");
        return { rows: await db.select().from(h.schema.authSessions) };
      },
      { allowSuspended: true }
    );
    assert.ok(rows.length > 0);
    assert.ok(
      rows.every(row => row.revokedAt),
      "all sessions revoked"
    );

    /* Its jobs wait instead of running; a deleted school's jobs are dropped */
    const { defineJob, enqueue } = h.modules.jobs;
    const ran = [];
    defineJob("test.lifecycle.probe", data => ran.push(data.tenantId), { attempts: 1 });
    await enqueue("test.lifecycle.probe", { tenantId: state.school.id }, { direct: true });
    await enqueue("test.lifecycle.probe", { tenantId: crypto.randomUUID() }, { direct: true });
    await enqueue("test.lifecycle.probe", { tenantId: h.tenant.id }, { direct: true });
    await settleJobs();
    assert.deepEqual(ran, [h.tenant.id], "only the active school's job ran");

    const [entry] = await entries(`schoolId=${state.school.id}&action=school.suspend`);
    assert.equal(entry.details.reason, "Fees unpaid since April");
    assert.ok(entry.details.sessionsEnded >= 1);
    assert.equal(entry.actor.label, "lifecycle@platform.test");
  });

  it("a suspended school's family asking for a code gets the same answer, and no code is made or sent", async () => {
    try {
      await freshOtp();
      const res = await request("POST", "/api/v1/auth/otp-requests", { as: null, body: { phone: "9876549901" } });
      assert.equal(res.status, 202, JSON.stringify(res.body));
      /* The generic answer (anti-enumeration): the same as while the school was active */
      assert.deepEqual(res.body, state.otpAnswer);
      await settleJobs();
      assert.equal(smsToFamily().length, 1, "no SMS since the active school's one");
      assert.equal(
        (await otp.cache.get(`auth:otp:code:${otp.phoneDigest(FAMILY_PHONE)}`)) ?? null,
        null,
        "no code kept"
      );
      /* The job itself finds no account to send to: the school is not active */
      assert.deepEqual(await otp.service.sendCode({ phone: FAMILY_PHONE }), { sent: false, reason: "unknown" });
      assert.equal(smsToFamily().length, 1);
    } finally {
      await freshOtp();
      Object.assign(otp.env.sms, otp.saved);
    }
  });

  it("resumes: people sign in again; tokens from before the suspension stay dead", async () => {
    const { data } = await ok("DELETE", `/schools/${state.school.id}/suspension`);
    assert.equal(data.status, "ACTIVE");
    assert.equal(data.suspendedAt, null);
    assert.equal((await request("GET", "/api/v1/academics/academic-years", { as: state.token })).status, 401);
    const session = await signIn({ email: state.email, password: state.password });
    assert.equal(session.status, 201);
    assert.equal(
      (await request("GET", "/api/v1/academics/academic-years", { as: session.body.data.accessToken })).status,
      200
    );
    assert.equal((await call("DELETE", `/schools/${state.school.id}/suspension`)).status, 409, "not suspended");
    assert.equal((await entries(`schoolId=${state.school.id}&action=school.resume`)).length, 1);
    await ok("POST", `/schools/${state.school.id}/suspension`, { reason: "Leaving the platform" });
  });

  it("refuses to delete without an export since the suspension unless told to, with a reason", async () => {
    const res = await call("POST", `/schools/${state.school.id}/deletion`, { confirmCode: "LCS" });
    assert.equal(res.status, 409);
    assert.match(res.body.message, /has not been exported since it was suspended/);
    const noReason = await call("POST", `/schools/${state.school.id}/deletion`, {
      confirmCode: "LCS",
      overrideExport: true
    });
    assert.equal(noReason.status, 400);
  });

  it("exports every table, collection and file of the suspended school, behind a short-lived link", async () => {
    const { data: queued } = await ok("POST", `/schools/${state.school.id}/exports`, undefined, 202);
    assert.equal(queued.status, "QUEUED");
    await settleJobs();
    const { data: item } = await ok("GET", `/schools/${state.school.id}/exports/${queued.id}`);
    assert.equal(item.status, "READY", item.error);
    assert.ok(item.sizeBytes > 0);
    assert.match(item.sha256, /^[0-9a-f]{64}$/);
    assert.ok(item.contents.tables > 10 && item.contents.files === 1);
    assert.ok(!("storageKey" in item), "where it is stored is not shown");
    state.exportId = item.id;
    assert.equal((await ok("GET", `/schools/${state.school.id}/exports`)).data[0].id, item.id);

    const { data: link } = await ok("POST", `/schools/${state.school.id}/exports/${item.id}/download-link`, {}, 201);
    assert.match(link.fileName, /^LCS-export-\d{4}-\d{2}-\d{2}\.tar\.gz$/);
    assert.ok(new Date(link.expiresAt) - Date.now() <= 10 * 60_000 + 5000, "it lasts minutes");
    const download = await fetch(`${h.base}${new URL(link.url).pathname}`);
    assert.equal(download.status, 200);
    const archive = Buffer.from(await download.arrayBuffer());
    const { createHash } = await import("node:crypto");
    assert.equal(createHash("sha256").update(archive).digest("hex"), item.sha256);

    const { readTarGz } = await import("../../src/common/export/tarball.js");
    const files = await readTarGz(archive);
    const manifest = JSON.parse(files.get("manifest.json"));
    assert.equal(manifest.format, "school-export-v1");
    assert.equal(manifest.school.code, "LCS");
    assert.ok(files.has("README.txt"));
    for (const table of manifest.postgres) assert.ok(files.has(table.file), table.file);

    /* A CSV per table, header first; encrypted values in the clear, digests and hashes left out */
    const csv = name => files.get(`postgres/${name}.csv`).toString().trim().split("\n");
    const [studentHeader, studentRow] = csv("students");
    const studentColumns = studentHeader.split(",");
    const studentValues = studentRow.split(",");
    const value = column => studentValues[studentColumns.indexOf(column)];
    assert.equal(value("religion"), "Buddhist");
    assert.equal(value("pen"), "29123456789");
    assert.equal(value("pen_digest"), "");
    assert.equal(manifest.postgres.find(t => t.table === "students").rows, 1);
    const users = csv("users");
    const userColumns = users[0].split(",");
    const head = users.find(line => line.includes(state.email)).split(",");
    assert.equal(head[userColumns.indexOf("password_hash")], "", "no password hash");
    assert.ok(manifest.postgres.find(t => t.table === "users").left_empty.includes("password_hash"));
    assert.ok(!archive.includes("scrypt$") && ![...files.values()].some(f => f.includes("scrypt$")));

    /* MongoDB collections as JSON lines (the school's audit log, with the platform's entries) */
    const audit = manifest.mongo.find(c => c.collection === "auditlogs");
    assert.ok(audit && audit.documents >= 1);
    const lines = files.get(audit.file).toString().trim().split("\n").map(JSON.parse);
    assert.ok(lines.some(line => line.role === "PLATFORM"));

    /* The uploaded files, at their storage paths, with their SHA-256 */
    const [file] = manifest.files;
    assert.equal(file.key, state.fileKey);
    assert.equal(files.get(file.path).toString(), "Library closes at 4 pm");
    assert.equal(file.sha256, createHash("sha256").update("Library closes at 4 pm").digest("hex"));

    const actions = (await entries(`schoolId=${state.school.id}&action=school.export.`)).map(e => e.action);
    for (const action of ["school.export.request", "school.export.ready", "school.export.download"]) {
      assert.ok(actions.includes(action), action);
    }
  });

  it("deletes in two steps: typed code, a grace period that can be cancelled, then a tombstone", async () => {
    const wrong = await call("POST", `/schools/${state.school.id}/deletion`, { confirmCode: "LSC" });
    assert.equal(wrong.status, 422);
    assert.match(wrong.body.message, /Type the school's code \(LCS\)/);

    const { data } = await ok("POST", `/schools/${state.school.id}/deletion`, {
      confirmCode: "lcs",
      reason: "Contract ended"
    });
    const due = new Date(data.deletion.dueAt);
    assert.ok(Math.abs(due - Date.now() - 14 * DAY) < 60_000, "due after the 14-day grace period");
    assert.equal(data.deletion.exportId, state.exportId);
    assert.equal(data.deletion.exportOverridden, false);
    assert.equal((await call("POST", `/schools/${state.school.id}/deletion`, { confirmCode: "LCS" })).status, 409);
    assert.equal((await call("DELETE", `/schools/${state.school.id}/suspension`)).status, 409, "no resume meanwhile");

    /* Cancelled, then confirmed again */
    const cancelled = await ok("DELETE", `/schools/${state.school.id}/deletion`);
    assert.equal(cancelled.data.deletion, null);
    assert.equal(cancelled.data.status, "SUSPENDED");
    await ok("POST", `/schools/${state.school.id}/deletion`, { confirmCode: "LCS" });

    /* Nothing happens before the date */
    const { deletionService } = await import("../../src/modules/platform/index.js");
    assert.deepEqual(await deletionService.runDue({ now: new Date(Date.now() + 13 * DAY) }), []);
    assert.equal((await ok("GET", `/schools/${state.school.id}`)).data.status, "SUSPENDED");

    /* On the date: databases, collections, files and registry entry go; a tombstone stays */
    const results = await deletionService.runDue({ now: new Date(Date.now() + 15 * DAY) });
    assert.deepEqual(results, [{ code: "LCS", deleted: true }]);

    assert.equal((await call("GET", `/schools/${state.school.id}`)).status, 404);
    const registry = await h.platformPool.query("SELECT count(*) FROM platform_tenants WHERE id = $1", [
      state.school.id
    ]);
    assert.equal(Number(registry.rows[0].count), 0);
    const directory = await h.platformPool.query(
      "SELECT count(*) FROM platform_account_directory WHERE tenant_id = $1",
      [state.school.id]
    );
    assert.equal(Number(directory.rows[0].count), 0);
    const pgDatabases = await h.platformPool.query("SELECT count(*) FROM pg_database WHERE datname = $1", [
      state.databases.database_name
    ]);
    assert.equal(Number(pgDatabases.rows[0].count), 0, "its PostgreSQL database is dropped");
    const mongoose = (await import("mongoose")).default;
    const { databases } = await mongoose.connection.db.admin().listDatabases();
    assert.ok(!databases.some(d => d.name === state.databases.mongo_database_name), "its MongoDB database is dropped");
    const { storage } = await import("../../src/common/storage/storage.js");
    assert.deepEqual(await storage.list(`${state.school.id}/`), [], "its files are removed");

    const { data: tombstones } = await ok("GET", "/deleted-schools");
    const tombstone = tombstones.find(t => t.id === state.school.id);
    assert.equal(tombstone.code, "LCS");
    assert.equal(tombstone.name, "Lifecycle School");
    assert.equal(tombstone.exportId, state.exportId);
    assert.equal(tombstone.deletionRequestedBy, "lifecycle@platform.test");
    assert.ok(tombstone.deletedAt);

    const [deleted] = await entries(`schoolId=${state.school.id}&action=school.delete`);
    assert.equal(deleted.outcome, "SUCCESS");
    assert.equal(deleted.details.filesRemoved, 1);
    assert.equal(deleted.details.exportId, state.exportId);
    const request_ = (await entries(`schoolId=${state.school.id}&action=school.delete.request`))[0];
    assert.equal(request_.details.exportOverridden, false);

    /* Its people can no longer sign in */
    assert.equal((await signIn({ email: state.email, password: state.password })).status, 401);
  });

  it("re-codes a school: sign-in takes the new code, the old one still reaches it and is never reused", async () => {
    const school = await onboard("RCS", "Recode School");
    const wrong = await call("PUT", `/schools/${school.school.id}/code`, { code: "RCX", confirmCode: "RXS" });
    assert.equal(wrong.status, 422);
    assert.equal(
      (await call("PUT", `/schools/${school.school.id}/code`, { code: "TST", confirmCode: "RCS" })).status,
      409,
      "another school's code"
    );

    const { data } = await ok("PUT", `/schools/${school.school.id}/code`, { code: "rcx", confirmCode: "RCS" });
    assert.equal(data.code, "RCX");
    assert.deepEqual(data.formerCodes, ["RCS"]);

    for (const schoolCode of ["RCX", "RCS"]) {
      const res = await signIn({ email: school.email, password: school.password, schoolCode });
      assert.equal(res.status, 201, `${schoolCode}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.data.school.code, "RCX");
    }
    const byEmail = await signIn({ email: school.email, password: school.password });
    assert.equal(byEmail.status, 201);

    /* The school's own profile follows */
    const { tenantRecord } = h.modules.tenancy;
    const { schoolAdminUrl } = await import("../../src/common/tenancy/adminUrls.js");
    const own = new pg.Client({ connectionString: schoolAdminUrl(await tenantRecord(school.school.id)) });
    await own.connect();
    const { rows } = await own.query("SELECT code FROM tenants WHERE id = $1", [school.school.id]);
    await own.end();
    assert.equal(rows[0].code, "RCX");

    /* Nobody else gets the old code */
    const reuse = await call("POST", "/schools", {
      school: {
        name: "Copycat School",
        code: "RCS",
        studentCount: 10,
        address: "2 Copy Lane",
        contactEmail: "office@copy.school",
        contactPhone: "+91 80 4000 6000"
      },
      admin: { firstName: "Copy", lastName: "Cat", email: "copy@cat.school" },
      modules: []
    });
    assert.equal(reuse.status, 409);

    const [entry] = await entries(`schoolId=${school.school.id}&action=school.recode`);
    assert.deepEqual(entry.details, { from: "RCS", to: "RCX" });
  });
});
