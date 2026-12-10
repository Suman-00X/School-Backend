import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, call, request, get, post, patch, person, settleJobs, tokenFor } from "../helpers/harness.js";

/* Privacy (AUD-016, AUD-034, AUD-065, AUD-066, AUD-067, AUD-122): what the audit trail keeps,
   retention and purge, erasure of a person, notices and consents, encryption of identifiers,
   typed documents, import files and the data-subject tools. Uses the year and sections of 03. */

const U = "/api/v1/users";
const P = "/api/v1/privacy";
const t = {};
const settle = () => new Promise(resolve => setTimeout(resolve, 150));
const put = (url, body, options = {}, status = 200) => call("PUT", url, { ...options, body }, status);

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
    /* Six on 1 June 2026: Class 1's usual age (the admission age rule, AR-E1-4) */
    dob: "2020-04-12",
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

/* Students this suite admits (erased at the end, so later suites' student lists start with theirs) */
const admitted = [];
const admit = async (values, extra = {}) => {
  const res = await post(`${U}/students`, {
    user: values.student,
    profile: {
      bloodGroup: "AB-",
      category: "OBC",
      religion: "PARSI",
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
  admitted.push(res.data.id);
  return res;
};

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
      "PARSI",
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
    assert.equal((await get(`${P}/settings`, { as: h.tokens.principal })).data.retention.length, 12);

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
        noGuardianReason: "Test pupil",
        enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id }
      })
    ).data;
    admitted.push(t.leaver.id);
    const photo = await upload(
      { ownerType: "STUDENT", ownerId: t.leaver.id, category: "PHOTO" },
      { bytes: PNG, type: "image/png", name: "face.png" }
    );
    const document = await upload({
      ownerType: "STUDENT",
      ownerId: t.leaver.id,
      category: "DOCUMENT",
      documentType: "BIRTH_CERTIFICATE"
    });
    assert.equal(photo.status, 201, JSON.stringify(photo.body));
    await h.pool.query("UPDATE student_enrollments SET status = 'LEFT', updated_at = $2 WHERE student_id = $1", [
      t.leaver.id,
      daysAgo(4 * 365)
    ]);
    /* Consents (3 years from leaving): the leaver's go, a current student's stay */
    const stayer = admitted.find(id => id !== t.leaver.id);
    for (const studentId of [t.leaver.id, t.leaver.id, stayer])
      await h.pool.query(
        `INSERT INTO consent_records (tenant_id, student_id, purpose, status, channel, recorded_by)
         VALUES ($1, $2, 'PHOTO_PUBLICITY', 'GIVEN', 'PAPER_FORM', $3)`,
        [h.tenant.id, studentId, admin]
      );
    const consentsOf = async id =>
      Number((await sqlRows("SELECT count(*) FROM consent_records WHERE student_id = $1", [id]))[0].count);
    const stayerConsents = await consentsOf(stayer);
    const ledgerBefore = Number((await sqlRows("SELECT count(*) FROM journal_entries"))[0].count);

    assert.equal((await request("POST", `${P}/retention/runs`, { as: h.tokens.principal, body: {} })).status, 403);
    const runs = (await post(`${P}/retention/runs`, {}, {}, 200)).data;
    const removed = Object.fromEntries(runs.map(r => [r.dataClass, r.removed]));
    assert.equal(runs.length, 11);
    assert.ok(
      runs.every(r => !r.error && r.trigger === "MANUAL"),
      JSON.stringify(runs)
    );
    assert.ok(removed.sessions >= 2 && removed.authTokens >= 1 && removed.notifications >= 1, JSON.stringify(removed));
    assert.ok(removed.auditLog >= 1 && removed.helpdeskTickets >= 1 && removed.leaversOptionalData >= 1);
    assert.ok(removed.consentRecords >= 2, JSON.stringify(removed));
    assert.equal(await consentsOf(t.leaver.id), 0, "the leaver's consent records went");
    assert.equal(await consentsOf(stayer), stayerConsents, "a current student's stayed");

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
    const motherToken = tokenFor(t.erasedMotherUserId, "PARENT");
    const doc = await upload({
      ownerType: "STUDENT",
      ownerId: t.erased.id,
      category: "DOCUMENT",
      documentType: "OTHER"
    });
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

describe("Privacy: notice and consents (AUD-034)", () => {
  const N = `${P}/notices`;
  const C = `${P}/consents`;
  const GOV = "/api/v1/reports/government-exports";
  const inYear = () => ({ headers: { "x-academic-year-id": world.y1.id } });

  it("shows the template, marked for review, until the school publishes its own notice", async () => {
    const mine = (await get("/api/v1/me/privacy", { as: h.tokens.mother })).data;
    assert.equal(mine.published, false);
    assert.equal(mine.notice.status, "TEMPLATE");
    assert.equal(mine.notice.reviewRequired, true);
    assert.match(mine.notice.body, /^This notice explains how Test (Public )?School uses/);
    assert.match(mine.notice.body, /To be reviewed by the school/);
  });

  it("an administrator drafts, edits and publishes versions; the template is refused unchanged", async () => {
    const draft = (await post(N, { fromTemplate: true })).data;
    assert.equal(draft.status, "DRAFT");
    assert.equal(draft.fromTemplate, true);
    await post(N, {}, {}, 409);
    const unchanged = await request("POST", `${N}/${draft.id}/publication`);
    assert.equal(unchanged.status, 422);
    await patch(`${N}/${draft.id}`, { body: `${draft.body}\nReviewed by the Test School office.` });
    assert.equal((await request("POST", `${N}/${draft.id}/publication`, { as: h.tokens.principal })).status, 403);
    const published = await post(`${N}/${draft.id}/publication`, undefined, {}, 200);
    assert.equal(published.data.version, 1);
    assert.equal((await request("PATCH", `${N}/${draft.id}`, { body: { title: "Changed" } })).status, 409);
    t.noticeV1 = published.data;
  });

  it("everyone acknowledges the version in force once, and again after a new version", async () => {
    const before = (await get("/api/v1/me/privacy", { as: h.tokens.mother })).data;
    assert.deepEqual([before.published, before.acknowledged, before.notice.version], [true, false, 1]);
    const wrong = await request("POST", "/api/v1/me/privacy/acknowledgements", {
      as: h.tokens.mother,
      body: { noticeId: crypto.randomUUID() }
    });
    assert.equal(wrong.status, 422);
    const ack = await post(
      "/api/v1/me/privacy/acknowledgements",
      { noticeId: t.noticeV1.id },
      { as: h.tokens.mother },
      200
    );
    assert.equal(ack.data.acknowledged, true);
    await post("/api/v1/me/privacy/acknowledgements", { noticeId: t.noticeV1.id }, { as: h.tokens.mother }, 200);
    await post("/api/v1/me/privacy/acknowledgements", { noticeId: t.noticeV1.id }, { as: h.tokens.teacher }, 200);
    const list = (await get(N)).data;
    assert.equal(list.notices.find(n => n.id === t.noticeV1.id).acknowledgements, 2);

    const second = (await post(N, { title: "Privacy notice", body: "Version two of our notice." })).data;
    t.noticeV2 = (await post(`${N}/${second.id}/publication`, undefined, {}, 200)).data;
    assert.equal(t.noticeV2.version, 2);
    const after = (await get("/api/v1/me/privacy", { as: h.tokens.mother })).data;
    assert.deepEqual([after.acknowledged, after.notice.version], [false, 2]);
  });

  it("records the parents' consents at admission, against the notice in force", async () => {
    t.consent = distinctive("303");
    t.consentStudent = (
      await admit(t.consent, {
        consents: [
          { purpose: "CORE_EDUCATION", status: "GIVEN", givenByParentIndex: 0 },
          { purpose: "PHOTO_PUBLICITY", status: "REFUSED", givenByParentIndex: 0 },
          { purpose: "GOV_APAAR", status: "GIVEN", givenByParentIndex: 0 },
          { purpose: "MESSAGES_SMS", status: "GIVEN", givenByParentIndex: 0 }
        ]
      })
    ).data;
    t.consentMotherId = t.consentStudent.parents[0].parentId;
    t.consentMotherToken = tokenFor((await get(`${U}/parents/${t.consentMotherId}`)).data.userId, "PARENT");
    const state = (await get(`${C}?studentId=${t.consentStudent.id}`)).data;
    const of = purpose => state.purposes.find(p => p.purpose === purpose);
    assert.equal(of("CORE_EDUCATION").status, "GIVEN");
    assert.equal(of("CORE_EDUCATION").givenByParentId, t.consentMotherId);
    assert.equal(of("CORE_EDUCATION").noticeVersion, 2);
    assert.equal(of("CORE_EDUCATION").channel, "ADMISSION_FORM");
    assert.equal(of("PHOTO_PUBLICITY").status, "REFUSED");
    assert.equal(of("GOV_UDISE").status, "NOT_RECORDED");
    assert.equal(state.history.length, 4);
    /* The old APAAR consent date follows the record */
    const profile = (await get(`${U}/students/${t.consentStudent.id}`)).data;
    assert.ok(profile.apaarConsentOn);
    /* A bad parent index rolls the whole admission back */
    const bad = await request("POST", `${U}/students`, {
      body: {
        user: person("privconsent-bad"),
        noGuardianReason: "Test pupil",
        enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id },
        consents: [{ purpose: "CORE_EDUCATION", status: "GIVEN", givenByParentIndex: 2 }]
      }
    });
    assert.equal(bad.status, 422);
    assert.equal((await get(`${U}/students?search=privconsent-bad`)).meta.total, 0);
  });

  it("with the school's rule on, an admission needs the core consent", async () => {
    await patch(`${P}/settings`, { requireAdmissionConsent: true });
    const refused = await request("POST", `${U}/students`, {
      body: {
        user: person("privconsent-none"),
        noGuardianReason: "Test pupil",
        enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id }
      }
    });
    assert.equal(refused.status, 422);
    assert.match(refused.body.message, /core consent/);
    await patch(`${P}/settings`, { requireAdmissionConsent: false });
  });

  it("a parent sees and changes the child's consents; the core consent goes through the school", async () => {
    const url = `/api/v1/me/students/${t.consentStudent.id}/consents`;
    const mine = (await get(url, { as: t.consentMotherToken })).data;
    assert.equal(mine.find(c => c.purpose === "CORE_EDUCATION").changeable, false);
    assert.equal((await request("GET", url, { as: h.tokens.mother })).status, 404, "not her child");
    assert.equal(
      (await request("PUT", `${url}/CORE_EDUCATION`, { as: t.consentMotherToken, body: { given: false } })).status,
      400
    );
    const sms = (await put(`${url}/MESSAGES_SMS`, { given: false }, { as: t.consentMotherToken })).data;
    assert.equal(sms.find(c => c.purpose === "MESSAGES_SMS").status, "WITHDRAWN");
    const apaar = (await put(`${url}/GOV_APAAR`, { given: false }, { as: t.consentMotherToken })).data;
    assert.equal(apaar.find(c => c.purpose === "GOV_APAAR").status, "WITHDRAWN");
    assert.equal((await get(`${U}/students/${t.consentStudent.id}`)).data.apaarConsentOn, null);
    const email = (await put(`${url}/MESSAGES_EMAIL`, { given: false }, { as: t.consentMotherToken })).data;
    assert.equal(email.find(c => c.purpose === "MESSAGES_EMAIL").status, "REFUSED", "never given: refused");
    const history = (await get(`${C}?studentId=${t.consentStudent.id}`)).data.history;
    assert.ok(
      history.some(r => r.purpose === "MESSAGES_SMS" && r.status === "GIVEN"),
      "the earlier record is kept"
    );
  });

  it("a withdrawn channel stops SMS about the child; the in-app notice stays", async () => {
    const { notificationService } =
      await import("../../src/modules/communication/notifications/services/notification.service.js");
    const motherUserId = (await get(`${U}/parents/${t.consentMotherId}`)).data.userId;
    await h.inSchool(() =>
      notificationService.notify(
        { tenantId: h.tenant.id },
        {
          userIds: [motherUserId],
          type: "MESSAGE",
          title: "Consent check",
          body: "x",
          data: { studentId: t.consentStudent.id },
          channels: ["IN_APP", "SMS"]
        }
      )
    );
    await settleJobs();
    const sent = await h.model("Notification").findOne({ userId: motherUserId, title: "Consent check" }).lean();
    assert.deepEqual(
      sent.deliveries.map(d => [d.channel, d.status]),
      [
        ["IN_APP", "SENT"],
        ["SMS", "SKIPPED"]
      ]
    );
  });

  it("the office sees every student's status, and records a paper form", async () => {
    assert.equal((await request("POST", C, { as: h.tokens.teacher, body: {} })).status, 403);
    const recorded = await post(C, {
      studentId: t.consentStudent.id,
      channel: "PAPER_FORM",
      consents: [{ purpose: "GOV_UDISE", status: "GIVEN", givenByParentId: t.consentMotherId }]
    });
    assert.equal(recorded.data.purposes.find(p => p.purpose === "GOV_UDISE").channel, "PAPER_FORM");
    const wrongParent = await request("POST", C, {
      body: {
        studentId: t.consentStudent.id,
        consents: [{ purpose: "GOV_UDISE", status: "GIVEN", givenByParentId: world.motherId }]
      }
    });
    assert.equal(wrongParent.status, 422);
    const overview = await get(`${C}/overview?sectionId=${world.s1A.id}&limit=100`, { as: h.tokens.office });
    const row = overview.data.find(r => r.id === t.consentStudent.id);
    assert.deepEqual(
      [row.consents.CORE_EDUCATION, row.consents.GOV_APAAR, row.consents.GOV_UDISE],
      ["GIVEN", "WITHDRAWN", "GIVEN"]
    );
  });

  it("government files leave out a withdrawn APAAR consent, and anyone without consent when the school says so", async () => {
    await patch("/api/v1/academics/nep-policy", { udiseExport: true, apaarExport: true, udiseCode: "09123456789" });
    const name = `${t.consent.student.firstName} ${t.consent.student.lastName}`.toUpperCase();
    const apaar = (
      await request("GET", `${GOV}/apaar?format=csv&sectionId=${world.s1A.id}`, inYear())
    ).buffer.toString();
    assert.ok(!apaar.includes(name), "withdrawn: not in the APAAR file");
    const readiness = (await get(`${GOV}/readiness?sectionId=${world.s1A.id}`, inYear())).data;
    assert.ok(readiness.apaar.consentWithdrawn >= 1);

    const udise = () => request("GET", `${GOV}/udise?format=csv&sectionId=${world.s1A.id}`, inYear());
    assert.ok((await udise()).buffer.toString().includes(name));
    await patch(`${P}/settings`, { governmentExportRequiresConsent: true });
    const strict = (await udise()).buffer.toString();
    assert.ok(strict.includes(name), "consent given: in");
    assert.ok(strict.includes(t.consent.pen), "the PEN is decrypted into the file");
    assert.ok(!strict.includes("FSTUDENT1 LSTUDENT1"), "no consent recorded: out");
    await patch(`${P}/settings`, { governmentExportRequiresConsent: false });
  });
});

describe("Privacy: field-level encryption of identifiers and category data (AUD-065)", () => {
  it("stores PEN, APAAR id, category, religion and income encrypted; the API returns them plain", async () => {
    const values = t.auditFamily;
    const [student] = (
      await h.pool.query(
        "SELECT id, pen, pen_digest, apaar_id, apaar_id_digest, category, religion FROM students WHERE pen_digest IS NOT NULL AND id IN (SELECT s.id FROM students s JOIN users u ON u.id = s.user_id WHERE u.email = $1)",
        [values.student.email]
      )
    ).rows;
    for (const column of ["pen", "apaar_id", "category", "religion"]) assert.match(student[column], /^enc:v1:/, column);
    assert.match(student.pen_digest, /^[0-9a-f]{64}$/);
    const text = JSON.stringify(student);
    assert.ok(!text.includes(values.pen) && !text.includes(values.apaarId) && !text.includes("PARSI"));
    const read = (await get(`${U}/students/${student.id}`)).data;
    assert.deepEqual(
      [read.pen, read.apaarId, read.category, read.religion],
      [values.pen, values.apaarId, "OBC", "PARSI"]
    );
    assert.ok(!("penDigest" in read));

    const [parent] = (
      await h.pool.query(
        "SELECT p.id, p.annual_income, p.annual_income_encrypted FROM parents p JOIN users u ON u.id = p.user_id WHERE u.email = $1",
        [values.mother.email]
      )
    ).rows;
    assert.equal(parent.annual_income, null);
    assert.match(parent.annual_income_encrypted, /^enc:v1:/);
    assert.equal((await get(`${U}/parents/${parent.id}`)).data.annualIncome, "987654.00");

    /* Still one PEN per school, compared without decrypting */
    const other = (await admit(distinctive("404"))).data;
    const taken = await request("PATCH", `${U}/students/${other.id}`, { body: { pen: values.pen } });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.message, `Another student already has the PEN ${values.pen}`);
  });

  it("encrypts values written before (one-off backfill), once", async () => {
    const { encryptExistingFields } =
      await import("../../src/modules/privacy/shared/services/fieldEncryptionBackfill.js");
    const student = (await admit(distinctive("505"))).data;
    await h.pool.query(
      "UPDATE students SET pen = '61234500001', pen_digest = NULL, category = 'SC', religion = NULL WHERE id = $1",
      [student.id]
    );
    const parentId = student.parents[0].parentId;
    await h.pool.query("UPDATE parents SET annual_income = 4321, annual_income_encrypted = NULL WHERE id = $1", [
      parentId
    ]);
    const pending = await h.inSchool(() => encryptExistingFields(h.tenant.id, { dryRun: true }));
    assert.ok(pending.students >= 1 && pending.parents >= 1, JSON.stringify(pending));
    /* Readable meanwhile (plain values pass through) */
    assert.equal((await get(`${U}/students/${student.id}`)).data.category, "SC");

    const done = await h.inSchool(() => encryptExistingFields(h.tenant.id));
    assert.ok(done.students >= 1 && done.parents >= 1);
    const [row] = (await h.pool.query("SELECT pen, pen_digest, category FROM students WHERE id = $1", [student.id]))
      .rows;
    assert.match(row.pen, /^enc:v1:/);
    assert.match(row.category, /^enc:v1:/);
    assert.ok(row.pen_digest);
    const read = (await get(`${U}/students/${student.id}`)).data;
    assert.deepEqual([read.pen, read.category], ["61234500001", "SC"]);
    assert.equal((await get(`${U}/parents/${parentId}`)).data.annualIncome, "4321.00");
    assert.deepEqual(await h.inSchool(() => encryptExistingFields(h.tenant.id, { dryRun: true })), {
      students: 0,
      parents: 0,
      transportVehicles: 0
    });
  });

  it("asks S3 to encrypt every stored file", async () => {
    const { serverSideEncryption } = await import("../../src/common/storage/s3.driver.js");
    assert.deepEqual(serverSideEncryption({}), { ServerSideEncryption: "AES256" });
    assert.deepEqual(serverSideEncryption({ s3Endpoint: "http://minio:9000" }), {});
    assert.deepEqual(serverSideEncryption({ s3ServerSideEncryption: "aws:kms", s3KmsKeyId: "key-1" }), {
      ServerSideEncryption: "aws:kms",
      SSEKMSKeyId: "key-1"
    });
    assert.throws(() => serverSideEncryption({ s3ServerSideEncryption: "rot13" }), /S3_SSE/);
  });
});

describe("Privacy: typed documents with access and retention per type (AUD-067)", () => {
  const F = "/api/v1/files";

  it("needs a type for a person's document, and the word that an Aadhaar copy is masked", async () => {
    t.docStudent = (await admit(distinctive("606"))).data;
    const base = { ownerType: "STUDENT", ownerId: t.docStudent.id, category: "DOCUMENT" };
    const untyped = await upload(base);
    assert.equal(untyped.status, 422);
    assert.match(untyped.body.message, /Choose what the document is/);
    const unconfirmed = await upload({ ...base, documentType: "IDENTITY_DOCUMENT" }, { name: "aadhaar-card.pdf" });
    assert.equal(unconfirmed.status, 422);
    assert.match(unconfirmed.body.message, /masked/);
    const identity = await upload(
      { ...base, documentType: "IDENTITY_DOCUMENT", aadhaarMasked: "true" },
      { name: "aadhaar-card-zephyrine.pdf" }
    );
    assert.equal(identity.status, 201, JSON.stringify(identity.body));
    assert.equal(identity.body.data.documentType, "IDENTITY_DOCUMENT");
    t.identityDoc = identity.body.data;
    const photo = await upload(
      { ownerType: "STUDENT", ownerId: t.docStudent.id, category: "PHOTO" },
      { bytes: PNG, type: "image/png", name: "face.png" }
    );
    assert.equal(photo.body.data.documentType, "PHOTOGRAPH");
    t.tc = (await upload({ ...base, documentType: "TRANSFER_CERTIFICATE" })).body.data;
    /* The storage key no longer carries the file's name */
    const stored = await h.model("StoredFile").findById(t.identityDoc.id).lean();
    assert.doesNotMatch(stored.storageKey, /aadhaar|zephyrine/i);
    assert.match(stored.storageKey, /\/[0-9a-f-]{36}\.pdf$/);
  });

  it("identity papers are for the office and management, never module managers", async () => {
    const librarian = (await post(`${U}/staff`, { role: "LIBRARIAN", user: person("privdoc-librarian") })).data;
    const as = { as: tokenFor(librarian.userId, "LIBRARIAN") };
    const list = await request("GET", `${F}?ownerType=STUDENT&ownerId=${t.docStudent.id}`, as);
    /* A librarian reads no student documents at all (AR-C2A-2), identity papers least of all */
    if (list.status === 200) {
      const types = list.body.data.map(f => f.documentType);
      assert.ok(!types.includes("IDENTITY_DOCUMENT"), "not listed for a librarian");
    } else assert.equal(list.status, 403);
    for (const url of [`${F}/${t.identityDoc.id}`, `${F}/${t.identityDoc.id}/download-url`])
      assert.ok([403, 404].includes((await request("GET", url, as)).status), url);
    /* The office and the principal see it */
    for (const token of [h.tokens.office, h.tokens.principal]) {
      const seen = await get(`${F}?ownerType=STUDENT&ownerId=${t.docStudent.id}`, { as: token });
      assert.ok(seen.data.some(f => f.id === t.identityDoc.id));
    }
    /* Documents from before types existed count as restricted until the office types them: HR
       reads staff documents (AR-C2A-2) but not restricted ones */
    const hr = { as: h.tokens.hrManager };
    const legacy = await h.model("StoredFile").create({
      tenantId: h.tenant.id,
      ownerType: "STAFF",
      ownerId: librarian.id,
      category: "DOCUMENT",
      fileName: "old-scan.pdf",
      contentType: "application/pdf",
      size: 10,
      checksum: "x",
      storageKey: `${h.tenant.id}/staff/${librarian.id}/legacy.pdf`,
      uploadedBy: h.admin.id
    });
    assert.equal((await request("GET", `${F}/${legacy.id}`, hr)).status, 404);
    const typed = await patch(`${F}/${legacy.id}`, { documentType: "QUALIFICATION" });
    assert.equal(typed.data.documentType, "QUALIFICATION");
    assert.equal((await request("GET", `${F}/${legacy.id}`, hr)).status, 200, "readable once typed");
    assert.equal(
      (await request("PATCH", `${F}/${legacy.id}`, { body: { documentType: "ADDRESS_PROOF" } })).status,
      422,
      "an Aadhaar-prone type needs the confirmation"
    );
  });

  it("removes a leaver's identity papers after their own period, keeps certificates", async () => {
    await h.pool.query("UPDATE student_enrollments SET status = 'LEFT', updated_at = $2 WHERE student_id = $1", [
      t.docStudent.id,
      daysAgo(400)
    ]);
    const runs = (await post(`${P}/retention/runs`, { dataClasses: ["leaverIdentityDocuments"] }, {}, 200)).data;
    assert.ok(runs[0].removed >= 1);
    const left = (await h.model("StoredFile").find({ ownerId: t.docStudent.id }).lean()).map(f => f.documentType);
    assert.ok(!left.includes("IDENTITY_DOCUMENT"));
    assert.ok(
      left.includes("TRANSFER_CERTIFICATE") && left.includes("PHOTOGRAPH"),
      "other types follow their own period"
    );
  });
});

describe("Privacy: bulk-import files and rows do not outlive the import (AUD-066)", () => {
  const I = "/api/v1/administration/imports";
  const fs = () => import("node:fs");
  const path = () => import("node:path");
  const fileOf = async key => (await path()).join(process.env.STORAGE_LOCAL_DIR, key);

  it("deletes the file and the preview rows when an import finishes; row errors name no one", async () => {
    const csv = [
      "First Name,Last Name,Email,Class Name,Section Name,Parent First Name,Parent Last Name,Parent Email,Parent Relation",
      "Orla,Import,orla.import@test.school,Class 1,A,Pia,Import,pia.import@test.school,MOTHER",
      "Dup,Import,orla.import@test.school,Class 1,A,Pia,Import,pia.import@test.school,MOTHER"
    ].join("\n");
    const form = new FormData();
    form.append("file", new Blob([csv], { type: "text/csv" }), "admissions.csv");
    const uploaded = await request("POST", `${I}/students`, { as: h.tokens.office, form });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    const importId = uploaded.body.data.id;
    const { storageKey } = await h.model("ImportJob").findById(importId).lean();
    assert.ok((await fs()).existsSync(await fileOf(storageKey)), "kept while being mapped");

    assert.equal((await request("POST", `${I}/${importId}/start`, { as: h.tokens.office })).status, 202);
    await settleJobs();
    const job = await h.model("ImportJob").findById(importId).lean();
    assert.equal(job.status, "COMPLETED");
    assert.deepEqual([job.succeeded, job.failed], [1, 1]);
    assert.equal(job.storageKey, undefined);
    assert.deepEqual(job.sampleRows ?? [], []);
    assert.ok(!(await fs()).existsSync(await fileOf(storageKey)), "the file is gone");
    assert.match(job.rowErrors[0].message, /already exists/);
    assert.ok(!JSON.stringify(job).includes("orla.import@test.school"), JSON.stringify(job.rowErrors));
    const imported = (await get(`${U}/students?search=orla.import`)).data[0];
    if (imported) admitted.push(imported.id);

    /* A finished import can be deleted; one being mapped is cancelled as before */
    assert.equal((await request("DELETE", `${I}/${importId}`, { as: h.tokens.office })).body.message, "Import deleted");
    assert.equal(await h.model("ImportJob").countDocuments({ _id: importId }), 0);
  });

  it("the nightly purge clears files and rows left by imports that finished before this change", async () => {
    const key = `${h.tenant.id}/imports/legacy-${Date.now()}.csv`;
    const file = await fileOf(key);
    (await fs()).mkdirSync((await path()).dirname(file), { recursive: true });
    (await fs()).writeFileSync(file, "First Name\nLegacy");
    const legacy = await h.model("ImportJob").create({
      tenantId: h.tenant.id,
      type: "STUDENTS",
      status: "COMPLETED",
      storageKey: key,
      sampleRows: [["Legacy"]],
      createdBy: h.admin.id,
      finishedAt: new Date()
    });
    await post(`${P}/retention/runs`, { dataClasses: ["imports"] }, {}, 200);
    const after = await h.model("ImportJob").findById(legacy.id).lean();
    assert.ok(after, "the record itself stays until its period");
    assert.equal(after.storageKey, undefined);
    assert.ok(!(await fs()).existsSync(file));
  });
});

describe("Privacy: data-principal tools (AUD-122)", () => {
  it("the school names its grievance officer, shown to everyone on My privacy", async () => {
    await patch(`${P}/settings`, {
      grievanceOfficer: {
        name: "Grace Officer",
        designation: "Vice principal",
        email: "Privacy@Test.School",
        responseDays: 15
      }
    });
    const contact = (await get("/api/v1/me/privacy", { as: h.tokens.mother })).data.contact;
    assert.deepEqual(contact, {
      name: "Grace Officer",
      designation: "Vice principal",
      email: "privacy@test.school",
      phone: null,
      responseDays: 15
    });
    assert.equal(
      (await request("PATCH", `${P}/settings`, { body: { grievanceOfficer: { responseDays: 400 } } })).status,
      400
    );
  });

  it("a parent sees and downloads what the school holds about their child, never another child", async () => {
    const children = (await get("/api/v1/me/students", { as: h.tokens.mother })).data;
    const child = children[0];
    const data = (await get(`/api/v1/me/students/${child.id}/data`, { as: h.tokens.mother })).data;
    assert.equal(data.profile.studentCode, child.studentCode);
    for (const section of [
      "account",
      "parents",
      "enrolments",
      "attendance",
      "marks",
      "fees",
      "documents",
      "consents",
      "sharedWith"
    ])
      assert.ok(section in data, section);
    assert.ok(data.behaviour.every(r => !("staffOnly" in r)));
    const mine = new Set(children.map(c => c.id));
    const other = [world.s1, world.s2, world.s3].find(s => s && !mine.has(s.id));
    if (other)
      assert.equal((await request("GET", `/api/v1/me/students/${other.id}/data`, { as: h.tokens.mother })).status, 404);

    const html = await request("GET", `/api/v1/me/students/${child.id}/data?format=html`, { as: h.tokens.mother });
    assert.equal(html.status, 200);
    assert.match(html.headers.get("content-type"), /text\/html/);
    assert.match(html.headers.get("content-disposition"), /attachment; filename="data-/);
    assert.match(html.buffer.toString(), /<h2>Shared with<\/h2>/);
    const json = await request("GET", `/api/v1/me/students/${child.id}/data?format=json`, { as: h.tokens.mother });
    assert.equal(JSON.parse(json.buffer.toString()).profile.studentCode, child.studentCode);
  });

  it("staff see their own record the same way", async () => {
    const mine = (await get("/api/v1/me/privacy/data", { as: h.tokens.teacher })).data;
    assert.equal(mine.about, "me");
    assert.ok("employment" in mine && "payslips" in mine && "leave" in mine);
    assert.equal(mine.account.email, "teacher@test.school");
  });

  it("a correction request becomes a ticket in Privacy and data, with the date the school answers by", async () => {
    const child = (await get("/api/v1/me/students", { as: h.tokens.mother })).data[0];
    const first = await post(
      "/api/v1/me/privacy/requests",
      { type: "CORRECTION", studentId: child.id, details: "The date of birth is wrong: it should be 2016-05-02" },
      { as: h.tokens.mother }
    );
    assert.match(first.data.ticketNumber, /^HD-/);
    assert.match(first.data.dueOn, /^\d{4}-\d{2}-\d{2}$/);
    const ticket = (await get(`/api/v1/me/helpdesk/tickets/${first.data.ticketId}`, { as: h.tokens.mother })).data;
    assert.equal(ticket.category.name, "Privacy and data");
    assert.match(ticket.description, /answers by/);
    await post(
      "/api/v1/me/privacy/requests",
      { type: "GRIEVANCE", details: "Complaint about photos" },
      { as: h.tokens.teacher }
    );
    const categories = (await get("/api/v1/helpdesk/categories")).data.filter(c => c.name === "Privacy and data");
    assert.equal(categories.length, 1, "created once");
    assert.equal(
      (await request("POST", "/api/v1/me/privacy/requests", { as: h.tokens.mother, body: { type: "CORRECTION" } }))
        .status,
      400
    );
  });
});

describe("Privacy: clean-up", () => {
  it("the students this suite admitted leave and are erased", async () => {
    const ids = [...new Set(admitted)];
    await h.pool.query("UPDATE student_enrollments SET status = 'LEFT' WHERE student_id = ANY($1)", [ids]);
    for (const studentId of ids) {
      const res = await request("POST", `${P}/erasures`, {
        body: { subjectType: "STUDENT", subjectId: studentId, reason: "OTHER", includeParents: true, confirm: "ERASE" }
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
    }
  });
});
