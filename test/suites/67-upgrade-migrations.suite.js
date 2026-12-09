import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { h, request } from "../helpers/harness.js";

/* AUD-026: upgrading a school that already holds data. A school database is built at an older
   release (migration 0050, before the diary, the behaviour upgrades, the helpdesk, payment
   voids and refund submission, field encryption and the archived-year guards), filled with a
   school's records the way that release stored them (an archived year among them), then
   registered the way a school is adopted (provisionTenant, which applies the 21 pending
   migrations in one transaction). Every record must survive, the data migrations must have
   converted what they convert, and the API of today must read and serve it, before and after
   the field-encryption backfill (AUD-065). */

const CODE = "UPGRADE";
const OLD_RELEASE = "0050_report_card_format";
const PASSWORD = "Upgrade12345";
const t = { ids: {} };
const show = res => `${res.status} ${JSON.stringify(res.body).slice(0, 300)}`;

/* A copy of the migrations folder that stops at the old release (same files, same checksums) */
const oldRelease = async folder => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "school-upgrade-"));
  (t.dirs ??= []).push(dir);
  fs.mkdirSync(path.join(dir, "meta"));
  const journal = JSON.parse(fs.readFileSync(path.join(folder, "meta", "_journal.json"), "utf8"));
  const last = journal.entries.findIndex(entry => entry.tag === OLD_RELEASE);
  assert.ok(last > 0, `${OLD_RELEASE} is in the journal`);
  journal.entries = journal.entries.slice(0, last + 1);
  for (const entry of journal.entries)
    fs.copyFileSync(path.join(folder, `${entry.tag}.sql`), path.join(dir, `${entry.tag}.sql`));
  fs.writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify(journal));
  return dir;
};

/* The school as the 0050 release stored it, in plain SQL (today's code cannot write it) */
const fillOldSchool = async (client, passwordHash) => {
  const id = () => randomUUID();
  const ids = t.ids;
  const insert = async (table, row) => {
    const columns = Object.keys(row);
    await client.query(
      `INSERT INTO ${table} (${columns.map(c => `"${c}"`).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
      Object.values(row)
    );
    return row.id;
  };
  const tenant = (ids.tenant = await insert("tenants", { id: id(), name: "Upgraded School", code: CODE }));
  const user = (role, firstName, lastName) =>
    insert("users", {
      id: id(),
      tenant_id: tenant,
      first_name: firstName,
      last_name: lastName,
      email: `${firstName.toLowerCase()}@upgrade.example`,
      role,
      password_hash: passwordHash,
      status: "ACTIVE"
    });
  ids.admin = await user("ADMIN", "Asha", "Admin");
  ids.teacher = await user("TEACHER", "Tara", "Teacher");
  ids.teacherProfile = await insert("teachers", {
    id: id(),
    tenant_id: tenant,
    user_id: ids.teacher,
    employee_code: "EMP-0001"
  });
  ids.studentUser = await user("STUDENT", "Ravi", "Kumar");
  ids.parentUser = await user("PARENT", "Meena", "Kumar");

  /* Two years: last year (archived below, once its records are in) and this year */
  const year = (name, start, end, current) =>
    insert("academic_years", {
      id: id(),
      tenant_id: tenant,
      year_name: name,
      start_date: start,
      end_date: end,
      is_current: current
    });
  ids.lastYear = await year("2025-26", "2025-04-01", "2026-03-31", false);
  ids.year = await year("2026-27", "2026-04-01", "2027-03-31", true);
  ids.class = await insert("classes", { id: id(), tenant_id: tenant, class_name: "Class 5", class_order: 5 });
  const section = academicYear =>
    insert("sections", {
      id: id(),
      tenant_id: tenant,
      academic_year_id: academicYear,
      class_id: ids.class,
      section_name: "A",
      class_teacher_id: ids.teacherProfile
    });
  ids.lastSection = await section(ids.lastYear);
  ids.section = await section(ids.year);

  ids.student = await insert("students", {
    id: id(),
    tenant_id: tenant,
    user_id: ids.studentUser,
    student_code: "STU-0001",
    admission_number: "ADM-2025-001",
    category: "OBC",
    religion: "Hindu",
    pen: "21345678901",
    apaar_id: "123456789012",
    /* As the admission stored a missing guardian's reason before migration 0083 (AUD-136) */
    description: "Joined mid-term\nNo parent or guardian on record: In the care of a children's home"
  });
  ids.parent = await insert("parents", {
    id: id(),
    tenant_id: tenant,
    user_id: ids.parentUser,
    parent_code: "PAR-0001",
    occupation: "Engineer",
    annual_income: "850000.00"
  });
  await insert("student_parents", {
    id: id(),
    tenant_id: tenant,
    student_id: ids.student,
    parent_id: ids.parent,
    relation: "MOTHER",
    is_primary_contact: true
  });
  for (const [academicYear, sectionId] of [
    [ids.lastYear, ids.lastSection],
    [ids.year, ids.section]
  ])
    await insert("student_enrollments", {
      id: id(),
      tenant_id: tenant,
      academic_year_id: academicYear,
      student_id: ids.student,
      section_id: sectionId,
      roll_number: "7"
    });

  /* Behaviour remarks with the old free-text categories (0053 turns them into the school's
     own categories, with severity and points), one of them in the year about to be archived */
  const remark = (kind, category, academicYear = ids.year, sectionId = ids.section) =>
    insert("behaviour_remarks", {
      id: id(),
      tenant_id: tenant,
      academic_year_id: academicYear,
      student_id: ids.student,
      section_id: sectionId,
      occurred_on: academicYear === ids.year ? "2026-07-10" : "2025-11-20",
      kind,
      category,
      remark: `${kind} about ${category}`,
      recorded_by: ids.teacher
    });
  ids.remarks = {
    appreciation: await remark("APPRECIATION", "KINDNESS"),
    concern: await remark("CONCERN", "PUNCTUALITY"),
    incident: await remark("INCIDENT", "SAFETY"),
    note: await remark("NOTE", "CLASSWORK"),
    unknownCategory: await remark("CONCERN", "MOBILE_PHONE"),
    archived: await remark("INCIDENT", "DISCIPLINE", ids.lastYear, ids.lastSection)
  };

  /* Fees: an invoice paid online, part of it refunded through the gateway, a refund request
     still waiting, and the school's finance settings */
  ids.feeHead = await insert("fee_heads", { id: id(), tenant_id: tenant, name: "Tuition", code: "TUI" });
  ids.plan = await insert("installment_plans", {
    id: id(),
    tenant_id: tenant,
    academic_year_id: ids.year,
    name: "Annual"
  });
  ids.installment = await insert("plan_installments", {
    id: id(),
    tenant_id: tenant,
    installment_plan_id: ids.plan,
    sequence: 1,
    name: "Annual",
    due_date: "2026-06-30",
    share_percent: "100"
  });
  ids.structure = await insert("fee_structures", {
    id: id(),
    tenant_id: tenant,
    academic_year_id: ids.year,
    name: "Class 5 fees"
  });
  await insert("fee_structure_items", {
    id: id(),
    tenant_id: tenant,
    fee_structure_id: ids.structure,
    fee_head_id: ids.feeHead,
    amount: "12000.00"
  });
  ids.invoice = await insert("invoices", {
    id: id(),
    tenant_id: tenant,
    invoice_number: "INV26-000001",
    student_id: ids.student,
    academic_year_id: ids.year,
    fee_structure_id: ids.structure,
    installment_plan_id: ids.plan,
    plan_installment_id: ids.installment,
    issue_date: "2026-04-05",
    due_date: "2026-06-30",
    subtotal: "12000.00",
    total: "12000.00",
    amount_paid: "12000.00",
    status: "PAID"
  });
  ids.payment = await insert("payments", {
    id: id(),
    tenant_id: tenant,
    invoice_id: ids.invoice,
    student_id: ids.student,
    amount: "12000.00",
    refunded_amount: "500.00",
    method: "ONLINE",
    status: "SUCCEEDED",
    receipt_number: "RCP26-000001",
    paid_at: "2026-04-10T05:30:00Z",
    gateway_provider: "razorpay",
    gateway_order_id: "order_old_1",
    gateway_payment_id: "pay_old_1"
  });
  ids.processedRefund = await insert("payment_refunds", {
    id: id(),
    tenant_id: tenant,
    student_id: ids.student,
    payment_id: ids.payment,
    invoice_id: ids.invoice,
    refund_number: "RFND26-000001",
    amount: "500.00",
    from_invoice: "500.00",
    method: "ORIGINAL",
    status: "PROCESSED",
    source: "STAFF",
    reason: "Bus fee charged twice",
    gateway_provider: "razorpay",
    gateway_refund_id: "rfnd_old_1",
    requested_by: ids.admin,
    approved_by: ids.admin,
    approved_at: "2026-04-12T05:30:00Z",
    processed_at: "2026-04-12T05:31:00Z"
  });
  ids.requestedRefund = await insert("payment_refunds", {
    id: id(),
    tenant_id: tenant,
    student_id: ids.student,
    payment_id: ids.payment,
    invoice_id: ids.invoice,
    amount: "200.00",
    from_invoice: "200.00",
    method: "ORIGINAL",
    status: "REQUESTED",
    source: "STAFF",
    reason: "Uniform not supplied",
    requested_by: ids.admin
  });
  await insert("finance_settings", { id: id(), tenant_id: tenant, refund_approval_limit: "1000.00" });

  /* References without a foreign key before 0087 (AUD-135), some pointing nowhere */
  const route = await insert("transport_routes", { id: id(), tenant_id: tenant, name: "North", code: "N1" });
  const stop = await insert("transport_route_stops", {
    id: id(),
    tenant_id: tenant,
    route_id: route,
    name: "Gate",
    sequence: 1
  });
  const ride = row =>
    insert("transport_assignments", {
      id: id(),
      tenant_id: tenant,
      academic_year_id: ids.lastYear,
      student_id: ids.student,
      route_id: route,
      stop_id: stop,
      ...row
    });
  /* Last year (archived below): an ended ride whose earlier one is gone, and the ride that replaced it */
  ids.endedRide = await ride({
    start_date: "2025-04-01",
    end_date: "2025-09-30",
    status: "ENDED",
    ended_at: "2025-09-30T10:00:00Z",
    previous_assignment_id: id()
  });
  ids.laterRide = await ride({ start_date: "2025-10-01", previous_assignment_id: ids.endedRide });
  ids.missingJournalEntry = id();
  ids.settlement = await insert("gateway_settlements", {
    id: id(),
    tenant_id: tenant,
    provider: "razorpay",
    settlement_id: "setl_upgrade_1",
    amount: "1000.00",
    settled_at: "2026-05-02T10:00:00Z",
    journal_entry_id: ids.missingJournalEntry
  });
  ids.missingClass = id();
  ids.fair = await insert("calendar_events", {
    id: id(),
    tenant_id: tenant,
    academic_year_id: ids.year,
    title: "Science fair",
    event_type: "EVENT",
    start_date: "2026-07-10",
    end_date: "2026-07-10",
    class_ids: [ids.class, ids.missingClass]
  });

  /* Last year is closed: read-only from now on (0004's archive guard) */
  await client.query("UPDATE academic_years SET archived_at = now() WHERE id = $1", [ids.lastYear]);
};

/* Everything a migration could lose or garble, read straight from the database */
const snapshot = async client => {
  const one = async (sql, params) => (await client.query(sql, params)).rows;
  return {
    users: await one("SELECT id, email, role::text, password_hash FROM users ORDER BY email"),
    years: await one(
      "SELECT id, year_name, is_current, archived_at IS NOT NULL AS archived FROM academic_years ORDER BY year_name"
    ),
    student: await one("SELECT id, student_code, admission_number, category, religion, pen, apaar_id FROM students"),
    parent: await one("SELECT id, parent_code, occupation, annual_income::text FROM parents"),
    links: await one("SELECT student_id, parent_id, relation::text FROM student_parents"),
    enrollments: await one(
      "SELECT academic_year_id, section_id, roll_number FROM student_enrollments ORDER BY academic_year_id"
    ),
    remarks: await one("SELECT id, kind::text, remark, academic_year_id FROM behaviour_remarks ORDER BY id"),
    invoice: await one(
      "SELECT id, invoice_number, total::text, amount_paid::text, balance::text, status::text FROM invoices"
    ),
    payment: await one(
      "SELECT id, amount::text, refunded_amount::text, status::text, receipt_number, gateway_payment_id FROM payments"
    ),
    refunds: await one(
      "SELECT id, refund_number, amount::text, status::text, method::text, gateway_refund_id FROM payment_refunds ORDER BY amount"
    ),
    finance: await one("SELECT refund_approval_limit::text FROM finance_settings")
  };
};

describe("upgrade: a school holding data at release 0050 is migrated to today's release (AUD-026)", () => {
  before(async () => {
    const { TENANT_MIGRATIONS, migrateDatabase, readMigrations } = await import("../../src/common/tenancy/migrator.js");
    const { adminUrlFor } = await import("../../src/common/tenancy/adminUrls.js");
    const { databaseNameFor } = await import("../../src/common/tenancy/provisioning.js");
    const { hashPassword } = await import("../../src/common/crypto/password.js");
    const env = (await import("../../src/common/config/env.config.js")).default;
    t.pending = readMigrations(TENANT_MIGRATIONS).length - readMigrations(await oldRelease(TENANT_MIGRATIONS)).length;

    /* The old release's database, as an earlier deploy left it */
    t.database = databaseNameFor(CODE);
    const admin = new pg.Client({ connectionString: env.tenancy.postgresAdminUrl });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${t.database}"`);
    await admin.query(`CREATE DATABASE "${t.database}"`);
    await admin.end();
    t.url = adminUrlFor(t.database);
    t.old = await migrateDatabase(t.url, await oldRelease(TENANT_MIGRATIONS));
    assert.equal(t.old.after, OLD_RELEASE);

    t.client = new pg.Client({ connectionString: t.url });
    await t.client.connect();
    await fillOldSchool(t.client, await hashPassword(PASSWORD));
    t.before = await snapshot(t.client);
  });
  after(async () => {
    await t.client?.end();
    for (const dir of t.dirs ?? []) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("adopting it applies every pending migration in one go", async () => {
    const provisioning = await import("../../src/common/tenancy/provisioning.js");
    const { databaseStatus, TENANT_MIGRATIONS } = await import("../../src/common/tenancy/migrator.js");
    const started = Date.now();
    const { record, profile } = await provisioning.provisionTenant({
      code: CODE,
      name: "Upgraded School",
      adopt: true
    });
    t.migratedInMs = Date.now() - started;
    assert.equal(profile.id, t.ids.tenant, "the school keeps its id");
    assert.equal(record.id, t.ids.tenant);
    const status = await databaseStatus(t.url, TENANT_MIGRATIONS);
    assert.equal(status.state, "current", JSON.stringify(status));
    assert.ok(t.pending >= 20, `${t.pending} migrations applied`);
    await h.modules.accountDirectory.rebuild(t.ids.tenant);
  });

  it("keeps every record as it was", async () => {
    assert.deepEqual(await snapshot(t.client), t.before);
  });

  it("converts the old behaviour categories into the school's own, with severity and points (0053)", async () => {
    const { rows } = await t.client.query(
      `SELECT r.id, r.kind::text, r.severity::text, r.points, c.key
         FROM behaviour_remarks r JOIN behaviour_categories c ON c.id = r.category_id`
    );
    const byId = Object.fromEntries(rows.map(r => [r.id, r]));
    const { remarks } = t.ids;
    const expected = {
      appreciation: ["KINDNESS", null, 3],
      concern: ["PUNCTUALITY", "MODERATE", -1],
      incident: ["SAFETY", "HIGH", -3],
      note: ["CLASSWORK", null, 0],
      unknownCategory: ["OTHER", "MODERATE", -1],
      archived: ["DISCIPLINE", "HIGH", -2]
    };
    for (const [name, [key, severity, points]] of Object.entries(expected))
      assert.deepEqual(
        [byId[remarks[name]].key, byId[remarks[name]].severity, byId[remarks[name]].points],
        [key, severity, points],
        name
      );
  });

  it("gives the school its starting helpdesk FAQs (0055) and new settings their defaults (0057)", async () => {
    const faqs = await t.client.query("SELECT count(*)::int AS n FROM helpdesk_faqs WHERE tenant_id = $1", [
      t.ids.tenant
    ]);
    assert.ok(faqs.rows[0].n >= 8);
    const settings = await t.client.query("SELECT payment_backdate_days FROM finance_settings");
    assert.equal(settings.rows[0].payment_backdate_days, 7);
  });

  it("keeps last year read-only, now with the newer guards too (0067)", async () => {
    await assert.rejects(
      t.client.query("UPDATE behaviour_remarks SET remark = 'edited' WHERE id = $1", [t.ids.remarks.archived]),
      /archived/i
    );
    await assert.rejects(
      t.client.query("INSERT INTO installment_plans (tenant_id, academic_year_id, name) VALUES ($1, $2, 'Late plan')", [
        t.ids.tenant,
        t.ids.lastYear
      ]),
      /archived/i
    );
  });

  it("gives the references without a foreign key one, clearing or reporting what points nowhere (0087, AUD-135)", async () => {
    const one = async (sql, params) => (await t.client.query(sql, params)).rows;
    /* A replaced ride's missing predecessor is cleared, in an archived year too; real links stay */
    const rides = Object.fromEntries(
      (await one("SELECT id, previous_assignment_id FROM transport_assignments")).map(r => [
        r.id,
        r.previous_assignment_id
      ])
    );
    assert.deepEqual(rides, { [t.ids.endedRide]: null, [t.ids.laterRide]: t.ids.endedRide });
    /* A settlement's ledger entry is never cleared: its key waits, NOT VALID, until it is fixed */
    const keys = Object.fromEntries(
      (
        await one(
          `SELECT conname, convalidated FROM pg_constraint
            WHERE conname IN ('transport_assignments_previous_assignment_id_transport_assignments_id_fk',
                              'gateway_settlements_journal_entry_id_journal_entries_id_fk')`
        )
      ).map(r => [r.conname.split("_")[0], r.convalidated])
    );
    assert.deepEqual(keys, { transport: true, gateway: false });
    assert.equal(
      (await one("SELECT journal_entry_id FROM gateway_settlements"))[0].journal_entry_id,
      t.ids.missingJournalEntry
    );
    /* New rows are checked by both keys */
    await assert.rejects(
      t.client.query("UPDATE transport_assignments SET previous_assignment_id = gen_random_uuid() WHERE id = $1", [
        t.ids.laterRide
      ]),
      /archived|foreign key/i
    );
    await assert.rejects(
      t.client.query("UPDATE gateway_settlements SET journal_entry_id = gen_random_uuid() WHERE id = $1", [
        t.ids.settlement
      ]),
      { code: "23503" }
    );
    /* An event naming a missing class is left as it was, still editable; its classes are checked when they change */
    await t.client.query("UPDATE calendar_events SET title = 'Science fair 2026' WHERE id = $1", [t.ids.fair]);
    assert.deepEqual((await one("SELECT class_ids FROM calendar_events"))[0].class_ids, [
      t.ids.class,
      t.ids.missingClass
    ]);
    await assert.rejects(
      t.client.query("UPDATE calendar_events SET class_ids = ARRAY[$2::uuid, gen_random_uuid()] WHERE id = $1", [
        t.ids.fair,
        t.ids.class
      ]),
      { code: "23503" }
    );
    await t.client.query("UPDATE calendar_events SET class_ids = ARRAY[$2::uuid] WHERE id = $1", [
      t.ids.fair,
      t.ids.class
    ]);
  });

  describe("today's API serves the upgraded school", () => {
    before(async () => {
      const login = await request("POST", "/api/v1/auth/login", {
        as: null,
        body: { schoolCode: CODE, email: "asha@upgrade.example", password: PASSWORD }
      });
      assert.equal(login.status, 201, `the old password still signs in: ${show(login)}`);
      t.token = login.body.data.accessToken ?? login.body.data.tokens?.accessToken;
      assert.ok(t.token, show(login));
    });
    const get = async url => {
      const res = await request("GET", `/api/v1${url}`, { as: t.token });
      assert.equal(res.status, 200, `${url}: ${show(res)}`);
      return res.body.data;
    };

    it("reads the student, the family and the year as they were stored", async () => {
      const student = await get(`/users/students/${t.ids.student}`);
      assert.equal(student.admissionNumber, "ADM-2025-001");
      assert.equal(student.pen, "21345678901");
      assert.equal(student.apaarId, "123456789012");
      assert.equal(student.category, "OBC");
      /* Migration 0083 moved the reason out of the description */
      assert.equal(student.noGuardianReason, "In the care of a children's home");
      assert.equal(student.description, "Joined mid-term");
      const parent = await get(`/users/parents/${t.ids.parent}`);
      assert.equal(Number(parent.annualIncome), 850000);
      const year = await get("/academics/academic-years/current");
      assert.equal(year.id, t.ids.year);
    });

    it("reads behaviour remarks with their converted categories", async () => {
      const remarks = await get(`/academics/behaviour-remarks?studentId=${t.ids.student}&limit=100`);
      const concern = remarks.find(r => r.id === t.ids.remarks.concern);
      assert.ok(concern, "this year's remarks are listed");
      assert.equal(concern.severity, "MODERATE");
      assert.equal(concern.points, -1);
    });

    it("reads the payment and its refunds; the waiting request can still be decided", async () => {
      const payment = await get(`/finance/payments/${t.ids.payment}`);
      assert.equal(payment.receiptNumber, "RCP26-000001");
      assert.equal(Number(payment.refundedAmount), 500);
      const refunds = await get(`/finance/refunds?paymentId=${t.ids.payment}&limit=100`);
      assert.deepEqual(refunds.map(r => [r.status, Number(r.amount)]).sort(), [
        ["PROCESSED", 500],
        ["REQUESTED", 200]
      ]);
      const rejected = await request("POST", `/api/v1/finance/refunds/${t.ids.requestedRefund}/rejection`, {
        as: t.token,
        body: { reason: "Uniform was supplied after all" }
      });
      assert.ok(rejected.status < 300, show(rejected));
      const settings = await get("/finance/settings");
      assert.equal(Number(settings.refundApprovalLimit), 1000);
    });

    it("after the field-encryption backfill (AUD-065) the values are encrypted at rest and read the same", async () => {
      const { encryptExistingFields } =
        await import("../../src/modules/privacy/shared/services/fieldEncryptionBackfill.js");
      const { runInTenant } = await import("../../src/common/tenancy/context.js");
      await runInTenant(t.ids.tenant, () => encryptExistingFields(t.ids.tenant));
      const raw = (await t.client.query("SELECT pen, apaar_id, pen_digest, apaar_id_digest FROM students")).rows[0];
      assert.notEqual(raw.pen, "21345678901");
      assert.notEqual(raw.apaar_id, "123456789012");
      assert.ok(raw.pen_digest && raw.apaar_id_digest, "digests filled: uniqueness enforced by the database again");
      const income = (await t.client.query("SELECT annual_income, annual_income_encrypted FROM parents")).rows[0];
      assert.ok(income.annual_income_encrypted);

      const student = await get(`/users/students/${t.ids.student}`);
      assert.deepEqual([student.pen, student.apaarId, student.category], ["21345678901", "123456789012", "OBC"]);
      assert.equal(Number((await get(`/users/parents/${t.ids.parent}`)).annualIncome), 850000);
    });
  });
});
