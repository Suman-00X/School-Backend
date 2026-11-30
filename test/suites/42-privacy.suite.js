import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, get, post, patch, person } from "../helpers/harness.js";

/* Privacy (AUD-016, AUD-034, AUD-065, AUD-066, AUD-067, AUD-122): what the audit trail keeps,
   retention and purge, erasure of a person, notices and consents, encryption of identifiers,
   typed documents, import files and the data-subject tools. Uses the year and sections of 03. */

const U = "/api/v1/users";
const P = "/api/v1/privacy";
const t = {};
const settle = () => new Promise(resolve => setTimeout(resolve, 150));

/* Smallest valid PNG (1×1) and a PDF */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);
const PDF = Buffer.from("%PDF-1.4\n%privacy test\n");
const upload = (fields, { bytes = PDF, type = "application/pdf", name = "proof.pdf", as = h.tokens.admin } = {}) => {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), name);
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return request("POST", "/api/v1/files", { as, form });
};
const sqlRows = async (text, values) => (await h.pool.query(text, values)).rows;
const daysAgo = days => new Date(Date.now() - days * 86_400_000);

/* A family with values distinctive enough to search every store for */
const distinctive = key => ({
  student: {
    firstName: `Zephyrine${key}`,
    lastName: `Quillfeather${key}`,
    email: `zq${key}@test.school`,
    phone: `+91 90000 1${key.padStart(4, "0")}`,
    dob: "2016-04-12",
    address: `${key} Lotus Lane Bengaluru 560001`
  },
  mother: {
    firstName: `Marigold${key}`,
    lastName: `Quillfeather${key}`,
    email: `mq${key}@test.school`,
    phone: `+91 90000 2${key.padStart(4, "0")}`
  },
  pen: `7${key.padStart(10, "0")}`,
  apaarId: `8${key.padStart(11, "0")}`
});

const admit = (values, extra = {}) =>
  post(`${U}/students`, {
    user: values.student,
    profile: {
      bloodGroup: "AB-",
      category: "OBC",
      religion: "Zoroastrian",
      motherTongue: "Konkani",
      pen: values.pen,
      apaarId: values.apaarId,
      description: `Allergic to peanuts ${values.student.firstName}`
    },
    parents: [
      {
        user: values.mother,
        profile: { occupation: "Astronomer", annualIncome: 987654 },
        relation: "MOTHER",
        isPrimaryContact: true
      }
    ],
    enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id },
    ...extra
  });

describe("Privacy: the audit trail keeps field names, not personal values (AUD-016c)", () => {
  it("stores no personal value of an admission, lists its fields, and sets a retention date", async () => {
    const values = distinctive("101");
    t.auditFamily = values;
    const admitted = (await admit(values)).data;
    await settle();

    const entry = await h.modules.AuditLog.findOne({
      permission: "users.students.admit",
      entityId: admitted.id
    }).lean();
    assert.ok(entry, "the admission is audited");
    assert.equal(entry.payloadPolicy, "fields-v1");
    const text = JSON.stringify(entry);
    for (const value of [
      values.student.firstName,
      values.student.email,
      values.student.phone,
      values.student.address,
      values.mother.firstName,
      values.mother.phone,
      values.pen,
      values.apaarId,
      "Zoroastrian",
      "OBC",
      "Konkani",
      "987654",
      "Astronomer",
      "Allergic"
    ])
      assert.ok(!text.includes(value), `the audit entry holds ${value}`);
    /* What changed is still there: every field name, ids and codes as values */
    assert.equal(entry.payload.user.firstName, "[redacted]");
    assert.equal(entry.payload.profile.religion, "[redacted]");
    assert.equal(entry.payload.parents[0].relation, "MOTHER");
    assert.equal(entry.payload.enrollment.sectionId, world.s1A.id);
    /* Kept two years by default */
    const days = (new Date(entry.retainUntil) - new Date(entry.createdAt)) / 86_400_000;
    assert.ok(Math.abs(days - 730) < 1, `retained ${days} days`);
    const indexes = await h.modules.AuditLog.collection.indexes();
    assert.ok(
      indexes.some(i => i.key.retainUntil === 1 && i.expireAfterSeconds === 0),
      "a TTL index on retainUntil"
    );
  });

  it("minimises entries written before the change (one-off script), once", async () => {
    const { minimiseLegacyAuditEntries } = await import("../../src/common/audit/minimiseLegacy.js");
    const old = await h.modules.AuditLog.collection.insertOne({
      tenantId: h.tenant.id,
      userId: h.admin.id,
      permission: "users.students.update",
      method: "PATCH",
      path: "/api/v1/users/students/x",
      payload: { religion: "Zoroastrian", status: "ACTIVE", reason: "Asked by Mrs Quillfeather" },
      createdAt: new Date("2025-01-10T10:00:00Z")
    });
    const result = await h.inSchool(() => minimiseLegacyAuditEntries(h.tenant.id));
    assert.ok(result.minimised >= 1);
    const after = await h.modules.AuditLog.findById(old.insertedId).lean();
    assert.deepEqual(after.payload, { religion: "[redacted]", status: "ACTIVE", reason: "[redacted]" });
    assert.equal(after.payloadPolicy, "fields-v1");
    assert.equal(new Date(after.retainUntil).toISOString(), "2027-01-10T10:00:00.000Z");
    assert.equal((await h.inSchool(() => minimiseLegacyAuditEntries(h.tenant.id))).minimised, 0, "idempotent");
  });
});

describe("Privacy: retention schedule and purge (AUD-016b)", () => {
  it("shows the schedule with defaults; an admin changes a period within its bounds", async () => {
    const settings = (await get(`${P}/settings`)).data;
    const byKey = Object.fromEntries(settings.retention.map(r => [r.key, r]));
    assert.equal(byKey.sessions.days, 90);
    assert.equal(byKey.auditLog.days, 730);
    assert.equal(byKey.idempotencyKeys.configurable, false);
    assert.equal((await get(`${P}/settings`, { as: h.tokens.principal })).data.retention.length, 10);

    assert.equal((await request("PATCH", `${P}/settings`, { body: { retention: { auditLog: 30 } } })).status, 400);
    assert.equal((await request("PATCH", `${P}/settings`, { body: { retention: { nope: 30 } } })).status, 400);
    assert.equal(
      (await request("PATCH", `${P}/settings`, { as: h.tokens.teacher, body: { retention: { sessions: 30 } } })).status,
      403
    );
    const changed = (await patch(`${P}/settings`, { retention: { sessions: 30, notifications: 60 } })).data;
    assert.equal(changed.retention.find(r => r.key === "sessions").days, 30);
    assert.equal(changed.retention.find(r => r.key === "sessions").changed, true);
    /* null: back to the default */
    const reset = (await patch(`${P}/settings`, { retention: { notifications: null } })).data;
    assert.equal(reset.retention.find(r => r.key === "notifications").days, 365);
  });

  it("a longer audit retention moves the expiry of existing entries", async () => {
    await patch(`${P}/settings`, { retention: { auditLog: 1000 } });
    const entry = await h.modules.AuditLog.findOne({ permission: "users.students.admit" }).lean();
    const days = (new Date(entry.retainUntil) - new Date(entry.createdAt)) / 86_400_000;
    assert.ok(Math.abs(days - 1000) < 1, `retained ${days} days`);
    await patch(`${P}/settings`, { retention: { auditLog: null } });
  });

  it("purges each class past its period, keeps newer records, and logs a count per class", async () => {
    const admin = h.admin.id;
    /* Sessions (30 days now): one signed out 40 days ago, one expired long ago, one live */
    for (const [revoked, expires] of [
      [daysAgo(40), daysAgo(10)],
      [null, daysAgo(45)],
      [null, new Date(Date.now() + 86_400_000)]
    ])
      await h.pool.query(
        `INSERT INTO auth_sessions (tenant_id, user_id, refresh_hash, expires_at, revoked_at, user_agent, ip_address)
         VALUES ($1, $2, 'h', $3, $4, 'PRIV-UA/1.0', '10.9.8.7')`,
        [h.tenant.id, admin, expires, revoked]
      );
    /* Tokens (30 days): used 40 days ago, and a live invitation */
    await h.pool.query(
      `INSERT INTO auth_tokens (tenant_id, user_id, purpose, token_hash, expires_at, used_at)
       VALUES ($1, $2, 'RESET', 'priv-old', $3, $3), ($1, $2, 'INVITE', 'priv-new', $4, NULL)`,
      [h.tenant.id, admin, daysAgo(40), new Date(Date.now() + 86_400_000)]
    );
    /* Notifications (365 days): read 400 days ago, read yesterday, unread and old */
    const Notification = h.model("Notification");
    await Notification.insertMany([
      { tenantId: h.tenant.id, userId: admin, type: "MESSAGE", title: "Old", body: "old", readAt: daysAgo(400) },
      { tenantId: h.tenant.id, userId: admin, type: "MESSAGE", title: "Recent", body: "new", readAt: daysAgo(1) },
      { tenantId: h.tenant.id, userId: admin, type: "MESSAGE", title: "Unread", body: "unread", readAt: null }
    ]);
    /* Audit trail: an entry past its retainUntil */
    await h.modules.AuditLog.collection.insertOne({
      tenantId: h.tenant.id,
      userId: admin,
      permission: "x.y.z",
      createdAt: daysAgo(900),
      retainUntil: daysAgo(170)
    });
    /* A ticket closed four years ago, with an attachment, and one closed yesterday */
    const categories = (await get("/api/v1/helpdesk/categories")).data;
    const other = categories.find(c => c.name === "Other");
    const raise = async subject =>
      (
        await post(
          "/api/v1/me/helpdesk/tickets",
          { type: "QUERY", categoryId: other.id, subject, description: "Details" },
          { as: h.tokens.mother }
        )
      ).data;
    const oldTicket = await raise("Retention old");
    const newTicket = await raise("Retention new");
    const form = new FormData();
    form.append("file", new Blob([PDF], { type: "application/pdf" }), "receipt.pdf");
    const attached = await request("POST", `/api/v1/me/helpdesk/tickets/${oldTicket.id}/attachments`, {
      as: h.tokens.mother,
      form
    });
    assert.equal(attached.status, 201, JSON.stringify(attached.body));
    for (const [ticket, at] of [
      [oldTicket, daysAgo(4 * 365)],
      [newTicket, daysAgo(1)]
    ])
      await h.pool.query("UPDATE helpdesk_tickets SET status = 'CLOSED', closed_at = $2 WHERE id = $1", [
        ticket.id,
        at
      ]);
    /* A leaver: left four years ago, with a photograph and a document */
    t.leaver = (
      await post(`${U}/students`, {
        user: person("privleaver"),
        profile: { bloodGroup: "O+", motherTongue: "Tulu", description: "Needs a front seat" },
        enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id }
      })
    ).data;
    const photo = await upload(
      { ownerType: "STUDENT", ownerId: t.leaver.id, category: "PHOTO" },
      { bytes: PNG, type: "image/png", name: "face.png" }
    );
    const document = await upload({ ownerType: "STUDENT", ownerId: t.leaver.id, category: "DOCUMENT" });
    assert.equal(photo.status, 201, JSON.stringify(photo.body));
    await h.pool.query("UPDATE student_enrollments SET status = 'LEFT', updated_at = $2 WHERE student_id = $1", [
      t.leaver.id,
      daysAgo(4 * 365)
    ]);
    const ledgerBefore = Number((await sqlRows("SELECT count(*) FROM journal_entries"))[0].count);

    assert.equal((await request("POST", `${P}/retention/runs`, { as: h.tokens.principal, body: {} })).status, 403);
    const runs = (await post(`${P}/retention/runs`, {}, {}, 200)).data;
    const removed = Object.fromEntries(runs.map(r => [r.dataClass, r.removed]));
    assert.equal(runs.length, 9);
    assert.ok(
      runs.every(r => !r.error && r.trigger === "MANUAL"),
      JSON.stringify(runs)
    );
    assert.ok(removed.sessions >= 2 && removed.authTokens >= 1 && removed.notifications >= 1, JSON.stringify(removed));
    assert.ok(removed.auditLog >= 1 && removed.helpdeskTickets >= 1 && removed.leaversOptionalData >= 1);

    assert.equal((await sqlRows("SELECT count(*) FROM auth_sessions WHERE user_agent = 'PRIV-UA/1.0'"))[0].count, "1");
    assert.deepEqual(
      (await sqlRows("SELECT token_hash FROM auth_tokens WHERE token_hash LIKE 'priv-%'")).map(r => r.token_hash),
      ["priv-new"]
    );
    assert.deepEqual(
      (await Notification.find({ userId: admin, title: { $in: ["Old", "Recent", "Unread"] } }).lean())
        .map(n => n.title)
        .sort(),
      ["Recent", "Unread"]
    );
    assert.equal(await h.modules.AuditLog.countDocuments({ permission: "x.y.z" }), 0);
    const tickets = (
      await sqlRows("SELECT id FROM helpdesk_tickets WHERE id = ANY($1)", [[oldTicket.id, newTicket.id]])
    ).map(r => r.id);
    assert.deepEqual(tickets, [newTicket.id]);
    assert.equal(await h.model("StoredFile").countDocuments({ ownerId: oldTicket.id }), 0, "attachment removed");
    const [leaver] = await sqlRows(
      "SELECT blood_group, mother_tongue, description, optional_data_purged_at FROM students WHERE id = $1",
      [t.leaver.id]
    );
    assert.deepEqual([leaver.blood_group, leaver.mother_tongue, leaver.description], [null, null, null]);
    assert.ok(leaver.optional_data_purged_at);
    const files = await h.model("StoredFile").find({ ownerId: t.leaver.id }).lean();
    assert.deepEqual(
      files.map(f => f.category),
      ["DOCUMENT"],
      "the photograph went, the document stayed"
    );
    assert.equal(document.status, 201);
    /* The books are never touched */
    assert.equal(Number((await sqlRows("SELECT count(*) FROM journal_entries"))[0].count), ledgerBefore);

    /* A second run finds nothing more of what it removed */
    const again = (await post(`${P}/retention/runs`, { dataClasses: ["sessions", "leaversOptionalData"] }, {}, 200))
      .data;
    assert.deepEqual(
      again.map(r => [r.dataClass, r.removed]),
      [
        ["sessions", 0],
        ["leaversOptionalData", 0]
      ]
    );
    const history = await get(`${P}/retention/runs?dataClass=sessions`);
    assert.ok(history.meta.total >= 2);
    assert.ok(history.data.every(r => r.dataClass === "sessions"));
  });

  it("archived years stay read-only, except inside the lifecycle code's own transaction", async () => {
    const client = await h.pool.connect();
    try {
      await client.query("BEGIN");
      const [year] = (
        await client.query(
          `INSERT INTO academic_years (tenant_id, year_name, start_date, end_date, archived_at)
           VALUES ($1, '2001-02', '2001-06-01', '2002-03-31', now()) RETURNING id`,
          [h.tenant.id]
        )
      ).rows;
      await client.query("SAVEPOINT guard");
      await assert.rejects(
        client.query("SELECT assert_academic_year_writable($1)", [year.id]),
        /archived and read-only/
      );
      await client.query("ROLLBACK TO SAVEPOINT guard");
      await client.query("SELECT set_config('app.privacy_lifecycle', 'on', true)");
      await client.query("SELECT assert_academic_year_writable($1)", [year.id]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("runs every night for every school", async () => {
    const { retentionPurgeJob } = await import("../../src/modules/privacy/retention/jobs/retentionPurge.job.js");
    assert.equal(retentionPurgeJob.name, "privacy.retentionPurge");
  });
});

/* Every text value of the school's PostgreSQL and MongoDB databases that contains one of `needles` */
const findAnywhere = async needles => {
  const found = [];
  const columns = (
    await h.pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'jsonb', 'ARRAY')`
    )
  ).rows;
  const patterns = needles.map(n => `%${n}%`);
  for (const { table_name: table, column_name: column } of columns) {
    const { rows } = await h.pool.query(
      `SELECT count(*)::int AS n FROM "${table}" WHERE "${column}"::text ILIKE ANY($1)`,
      [patterns]
    );
    if (rows[0].n) found.push(`${table}.${column} (${rows[0].n})`);
  }
  const mongo = h.modules.AuditLog.db;
  for (const { name } of await mongo.db.listCollections().toArray()) {
    for (const doc of await mongo.db.collection(name).find({}).toArray()) {
      const text = JSON.stringify(doc).toLowerCase();
      const hit = needles.find(n => text.includes(n.toLowerCase()));
      if (hit) found.push(`mongo ${name} ${doc._id} (${hit}) ${process.env.FIND_DEBUG ? text.slice(0, 600) : ""}`);
    }
  }
  return found;
};

describe("Privacy: erasing a person (AUD-016a)", () => {
  const E = `${P}/erasures`;

  it("refuses while the student is still enrolled, and says why", async () => {
    t.erase = distinctive("202");
    t.erased = (await admit(t.erase)).data;
    t.erasedMotherId = t.erased.parents[0].parentId;
    t.erasedMotherUserId = (await get(`${U}/parents/${t.erasedMotherId}`)).data.userId;
    const motherToken = (await import("../helpers/harness.js")).tokenFor(t.erasedMotherUserId, "PARENT");
    const doc = await upload({ ownerType: "STUDENT", ownerId: t.erased.id, category: "DOCUMENT" });
    assert.equal(doc.status, 201);
    const categories = (await get("/api/v1/helpdesk/categories")).data;
    const ticket = await post(
      "/api/v1/me/helpdesk/tickets",
      {
        type: "QUERY",
        categoryId: categories.find(c => c.name === "Academics").id,
        studentId: t.erased.id,
        subject: `About ${t.erase.student.firstName}`,
        description: `Please call ${t.erase.mother.phone}`
      },
      { as: motherToken }
    );
    t.erasedTicketId = ticket.data.id;
    await h.model("Notification").create({
      tenantId: h.tenant.id,
      userId: t.erased.userId,
      type: "MESSAGE",
      title: `Hello ${t.erase.student.firstName}`,
      body: "x"
    });
    await h.pool.query(
      `INSERT INTO auth_sessions (tenant_id, user_id, refresh_hash, expires_at, user_agent, ip_address)
       VALUES ($1, $2, 'h', now() + interval '1 day', 'Erase-UA', '10.1.1.1')`,
      [h.tenant.id, t.erased.userId]
    );

    const preview = (await get(`${E}/preview?subjectType=STUDENT&subjectId=${t.erased.id}`)).data;
    assert.equal(preview.canErase, false);
    assert.match(preview.blockers[0], /still enrolled/);
    assert.deepEqual(
      preview.parentsErasedWith.map(p => p.relation),
      ["MOTHER"],
      "the mother has no other child here"
    );
    const body = { subjectType: "STUDENT", subjectId: t.erased.id, reason: "DATA_PRINCIPAL_REQUEST", confirm: "ERASE" };
    const refused = await request("POST", E, { body });
    assert.equal(refused.status, 422);
    assert.match(refused.body.message, /Mark them as left/);
    /* Only the administrator */
    for (const token of [h.tokens.principal, h.tokens.office, h.tokens.teacher])
      assert.equal((await request("POST", E, { as: token, body })).status, 403);
    assert.equal((await request("POST", E, { body: { ...body, confirm: "yes" } })).status, 400);
  });

  it("erases a student who left, with the parent left without another child", async () => {
    await patch(`/api/v1/academics/enrollments/${t.erased.enrollment.id}`, { status: "LEFT" });
    const res = await post(E, {
      subjectType: "STUDENT",
      subjectId: t.erased.id,
      reason: "DATA_PRINCIPAL_REQUEST",
      reference: "HD-0042",
      includeParents: true,
      confirm: "ERASE"
    });
    const erasure = res.data;
    assert.equal(erasure.status, "COMPLETED", JSON.stringify(erasure));
    assert.equal(erasure.subjectCode, t.erased.studentCode);
    assert.equal(erasure.parentsErased.length, 1);
    assert.ok(erasure.counts.files >= 1 && erasure.counts.sessions === 1 && erasure.counts.helpdeskTickets === 1);
    assert.ok(!res.message.includes(t.erase.student.firstName));
    t.erasureId = erasure.id;
    t.statutoryId = erasure.statutoryRecordId;
    await settle();

    const leftovers = await findAnywhere([
      t.erase.student.firstName,
      t.erase.student.email,
      t.erase.student.phone,
      t.erase.student.address,
      t.erase.mother.firstName,
      t.erase.mother.email,
      t.erase.mother.phone,
      t.erase.pen,
      t.erase.apaarId,
      `Allergic to peanuts ${t.erase.student.firstName}`
    ]);
    assert.deepEqual(leftovers, [], "nothing of the family is left anywhere");

    /* Gone from the directories; the account cannot sign in */
    await get(`${U}/students/${t.erased.id}`, {}, 404);
    const listed = await get(`${U}/students?search=${encodeURIComponent(t.erased.studentCode)}`);
    assert.equal(listed.meta.total, 0);
    const [account] = (
      await h.pool.query("SELECT first_name, last_name, email, is_active, erased_at FROM users WHERE id = $1", [
        t.erased.userId
      ])
    ).rows;
    assert.deepEqual(
      [account.first_name, account.last_name, account.is_active],
      ["Erased", `student ${t.erased.studentCode}`, false]
    );
    assert.ok(account.erased_at);
    const directory = await h.platformPool.query(
      "SELECT count(*)::int AS n FROM platform_account_directory WHERE user_id = ANY($1)",
      [[t.erased.userId, t.erasedMotherUserId]]
    );
    assert.equal(directory.rows[0].n, 0);
    assert.equal(await h.model("StoredFile").countDocuments({ ownerId: t.erased.id }), 0, "documents deleted");
    const [ticket] = (
      await h.pool.query("SELECT subject, student_id FROM helpdesk_tickets WHERE id = $1", [t.erasedTicketId])
    ).rows;
    assert.deepEqual([ticket.subject, ticket.student_id], ["[erased]", null]);
    /* The enrolment (statutory) stays, under the placeholder name */
    assert.equal(
      (await h.pool.query("SELECT count(*)::int AS n FROM student_enrollments WHERE student_id = $1", [t.erased.id]))
        .rows[0].n,
      1
    );
  });

  it("keeps the admission register entry, encrypted, for the administrator only", async () => {
    const [raw] = (
      await h.pool.query("SELECT payload, retain_until FROM statutory_records WHERE id = $1", [t.statutoryId])
    ).rows;
    assert.match(raw.payload, /^enc:v1:/);
    assert.ok(raw.retain_until.getFullYear() >= new Date().getFullYear() + 99);
    const record = (await get(`${P}/statutory-records/${t.statutoryId}`)).data;
    assert.equal(record.kind, "ADMISSION_REGISTER");
    assert.equal(record.payload.student.firstName, t.erase.student.firstName);
    assert.equal(record.payload.student.admissionNumber, t.erased.admissionNumber);
    assert.deepEqual(
      record.payload.parents.map(p => p.relation),
      ["MOTHER"]
    );
    assert.equal(record.payload.enrolments[0].status, "LEFT");
    await get(`${P}/statutory-records/${t.statutoryId}`, { as: h.tokens.principal }, 403);
    const list = await get(`${P}/statutory-records?subjectCode=${t.erased.studentCode}`);
    assert.equal(list.meta.total, 1);
    assert.equal(list.data[0].payload, undefined, "lists never decrypt");
  });

  it("is idempotent, and recorded without the erased values", async () => {
    const again = await post(E, {
      subjectType: "STUDENT",
      subjectId: t.erased.id,
      reason: "DATA_PRINCIPAL_REQUEST",
      confirm: "ERASE"
    });
    assert.equal(again.data.id, t.erasureId);
    const log = await get(`${E}?subjectType=PARENT`);
    assert.ok(log.data.some(e => e.viaErasureId === t.erasureId && e.subjectId === t.erasedMotherId));
    /* The erasure's own audit entry names no one */
    const entry = await h.modules.AuditLog.findOne({ permission: "privacy.erasures.erase" }).lean();
    assert.ok(!JSON.stringify(entry).includes(t.erase.student.firstName));
    assert.equal(entry.payload.subjectId, t.erased.id);
  });

  it("an employee: only once their sign-in is disabled; a service record is kept", async () => {
    const staff = (await post(`${U}/staff`, { role: "STAFF", user: person("priverase-staff") })).data;
    const body = { subjectType: "STAFF", subjectId: staff.id, reason: "PURPOSE_SERVED", confirm: "ERASE" };
    const blocked = await request("POST", E, { body });
    assert.equal(blocked.status, 422);
    assert.match(blocked.body.message, /Deactivate it first/);
    await request("DELETE", `${U}/${staff.userId}`);
    const erasure = (await post(E, body)).data;
    assert.equal(erasure.status, "COMPLETED");
    const record = (await get(`${P}/statutory-records/${erasure.statutoryRecordId}`)).data;
    assert.equal(record.kind, "EMPLOYMENT_RECORD");
    assert.equal(record.payload.person.employeeCode, staff.employeeCode);
    assert.equal((await findAnywhere(["priverase-staff@test.school"])).length, 0);
  });

  it("a parent alone: refused while linked to a child who is not erased", async () => {
    const res = await request("POST", E, {
      body: { subjectType: "PARENT", subjectId: world.motherId, reason: "OTHER", confirm: "ERASE" }
    });
    assert.equal(res.status, 422);
    assert.match(res.body.message, /linked to/);
  });
});
