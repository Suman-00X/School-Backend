import assert from "node:assert/strict";
import { describe, it, after } from "node:test";
import { h, world, request, get, post, patch, del, settleJobs } from "../helpers/harness.js";

/* AUD-031: moving a school in. Students keeping their old admission numbers (and the school's
   series carrying on after them), parents found by phone, roll numbers, a second parent;
   teachers and staff without invitations until the school sends them; every import with a
   template that passes, a dry run, and a commit that adds nothing the second time. */

const I = "/api/v1/administration/imports";
const U = "/api/v1/users";
const POLICY = "/api/v1/academics/enrollments/policy";

export const uploadCsv = (slug, csv, { as = h.tokens.admin, fields = {} } = {}) => {
  const form = new FormData();
  form.append("file", new Blob([csv], { type: "text/csv" }), `${slug}.csv`);
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return request("POST", `${I}/${slug}`, { as, form });
};

/* Upload, start, wait: the finished import */
export const runImport = async (slug, csv, options = {}) => {
  const uploaded = await uploadCsv(slug, csv, options);
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  await post(`${I}/${uploaded.body.data.id}/start`, {}, { as: options.as ?? h.tokens.admin }, 202);
  await settleJobs();
  return (await get(`${I}/${uploaded.body.data.id}`, { as: options.as ?? h.tokens.admin })).data;
};

const templateOf = async (slug, as = h.tokens.admin) => {
  const res = await request("GET", `${I}/${slug}/template`, { as });
  assert.equal(res.status, 200);
  return res.buffer.toString();
};

describe("migration imports: students with their old numbers (AUD-031)", () => {
  after(async () => {
    /* Later suites expect the generated yearly numbers */
    await patch(POLICY, { admissionNumbers: { series: "YEARLY" } });
  });

  const header =
    "Admission No,First Name,Last Name,Email,Class,Section,Roll No,Parent First Name,Parent Last Name,Parent Email,Parent Phone,Parent Relation,Second Parent Phone,Second Parent Relation,No Guardian Reason";
  const rows = [
    "2019/0457,Anil,Kapoor,anil.k@test.school,Class 1,A,41,Sunita,Kapoor,sunita.k@test.school,+91 90000 11111,MOTHER,,,",
    /* A sibling: the mother found by her phone alone, written differently */
    "2019/0458,Bina,Kapoor,bina.k@test.school,Class 1,A,42,,,,090000-11111,MOTHER,,,",
    /* A second parent: the existing mother of the earlier suites, by phone */
    "2019/0460,Charu,Lal,charu.l@test.school,Class 1,A,,Ravi,Lal,ravi.l@test.school,,FATHER,+91 99999 00001,MOTHER,",
    /* Taken number (row 2's) and a new student */
    "2019/0457,Dev,Nair,dev.n@test.school,Class 1,A,,,,,,,,,Old records list no parent",
    /* No number: the next of the school's series */
    ",Esha,Pillai,esha.p@test.school,Class 1,A,,,,,,,,,Old records list no parent"
  ];
  const csv = [header, ...rows].join("\n");

  it("keeps old admission numbers only when asked; the column is a field then", async () => {
    const plain = await uploadCsv("students", csv);
    assert.equal(plain.status, 201);
    assert.equal(
      plain.body.data.fields.find(f => f.field === "admissionNumber"),
      undefined
    );
    await del(`${I}/${plain.body.data.id}`);

    const keeping = await uploadCsv("students", csv, { fields: { keepAdmissionNumbers: "true" } });
    assert.equal(keeping.status, 201);
    const job = keeping.body.data;
    assert.equal(job.options.keepAdmissionNumbers, true);
    assert.equal(job.fields.find(f => f.field === "admissionNumber").column, "Admission No");
    assert.equal(job.fields.find(f => f.field === "rollNumber").column, "Roll No");
    assert.equal(job.fields.find(f => f.field === "parent2Phone").column, "Second Parent Phone");
    world.legacyImportId = job.id;
  });

  it("dry-runs every row without writing", async () => {
    /* The earlier suites' mother carries this phone number */
    await h.pool.query("UPDATE users SET phone = '99999 00001' WHERE email = 'mother@test.school'");
    const before = (await h.pool.query("SELECT count(*)::int AS n FROM students")).rows[0].n;
    const res = await post(`${I}/${world.legacyImportId}/dry-run`, {}, {}, 200);
    assert.match(
      res.message,
      /^Dry run: 4 rows would be imported, 0 already in the school would be skipped, 1 need attention/
    );
    assert.deepEqual(res.data.dryRun.rowErrors, [
      { row: 5, message: "Admission number 2019/0457 is also on row 2 of this file" }
    ]);
    assert.equal((await h.pool.query("SELECT count(*)::int AS n FROM students")).rows[0].n, before);
    assert.equal(res.data.status, "MAPPING");
  });

  it("imports with the old numbers, roll numbers and parents, and continues the series", async () => {
    await post(`${I}/${world.legacyImportId}/start`, {}, {}, 202);
    await settleJobs();
    const job = (await get(`${I}/${world.legacyImportId}`)).data;
    assert.equal(job.status, "COMPLETED");
    assert.deepEqual([job.succeeded, job.skipped, job.failed], [4, 0, 1]);
    assert.equal(job.rowErrors[0].row, 5);
    /* The series moved past the highest kept number before the rows were written */
    assert.deepEqual(job.summary.admissionNumbers, {
      series: "CONTINUOUS",
      prefix: "2019/",
      width: 4,
      next: "2019/0461",
      highest: "2019/0460"
    });

    const { rows: students } = await h.pool.query(
      `SELECT u.email, s.admission_number AS "number", e.roll_number AS roll
         FROM students s JOIN users u ON u.id = s.user_id JOIN student_enrollments e ON e.student_id = s.id
        WHERE u.email IN ('anil.k@test.school','bina.k@test.school','charu.l@test.school','esha.p@test.school')
        ORDER BY u.email`
    );
    assert.deepEqual(
      students.map(s => [s.email, s.number]),
      [
        ["anil.k@test.school", "2019/0457"],
        ["bina.k@test.school", "2019/0458"],
        ["charu.l@test.school", "2019/0460"],
        ["esha.p@test.school", "2019/0461"]
      ]
    );
    assert.equal(students.find(s => s.email === "anil.k@test.school").roll, "41");
    assert.equal(students.find(s => s.email === "bina.k@test.school").roll, "42");

    /* Bina joined Anil's mother (found by phone); Charu has a new father and the existing mother */
    const { rows: links } = await h.pool.query(
      `SELECT su.email AS student, pu.email AS parent, sp.relation, sp.is_primary_contact AS "primary"
         FROM student_parents sp
         JOIN students s ON s.id = sp.student_id JOIN users su ON su.id = s.user_id
         JOIN parents p ON p.id = sp.parent_id JOIN users pu ON pu.id = p.user_id
        WHERE su.email IN ('bina.k@test.school','charu.l@test.school') ORDER BY su.email, pu.email`
    );
    assert.deepEqual(
      links.map(l => [l.student, l.parent, l.relation, l.primary]),
      [
        ["bina.k@test.school", "sunita.k@test.school", "MOTHER", true],
        ["charu.l@test.school", "mother@test.school", "MOTHER", false],
        ["charu.l@test.school", "ravi.l@test.school", "FATHER", true]
      ]
    );

    /* A form admission takes the next number of the series */
    const next = await post(`${U}/students`, {
      user: { firstName: "Farah", lastName: "Qureshi", email: "farah.q@test.school" },
      parents: [],
      noGuardianReason: "Test pupil",
      enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id }
    });
    assert.equal(next.data.admissionNumber, "2019/0462");
    const policy = await get(POLICY);
    assert.deepEqual(policy.data.admissionNumbers, {
      series: "CONTINUOUS",
      prefix: "2019/",
      width: 4,
      next: "2019/0463"
    });
  });

  it("adds nothing when the same file is imported again", async () => {
    const studentsBefore = (await h.pool.query("SELECT count(*)::int AS n FROM students")).rows[0].n;
    const again = await runImport("students", csv, { fields: { keepAdmissionNumbers: "true" } });
    assert.equal(again.status, "COMPLETED");
    assert.deepEqual([again.succeeded, again.skipped, again.failed], [0, 4, 1]);
    assert.equal((await h.pool.query("SELECT count(*)::int AS n FROM students")).rows[0].n, studentsBefore);
    /* The series never moves backwards */
    assert.equal(again.summary.admissionNumbers.next, "2019/0463");
  });

  it("lets the school set its admission-number rule", async () => {
    const set = await patch(POLICY, { admissionNumbers: { series: "CONTINUOUS", prefix: "sv-", width: 5, next: 120 } });
    assert.deepEqual(set.data.admissionNumbers, { series: "CONTINUOUS", prefix: "SV-", width: 5, next: "SV-00120" });
    assert.match(set.message, /The next admission number is SV-00120$/);
    const bad = await request("PATCH", POLICY, { body: { admissionNumbers: { prefix: "a b" } } });
    assert.equal(bad.status, 400);
    const office = await request("PATCH", POLICY, {
      as: h.tokens.office,
      body: { admissionNumbers: { series: "YEARLY" } }
    });
    assert.equal(office.status, 403);
  });
});

describe("migration imports: teachers and staff (AUD-031)", () => {
  const csv = [
    "Employee ID,First Name,Last Name,Email,Mobile,Role,Department,Designation,Date of Joining,Employment Type",
    "EMP-0101,Kavya,Iyer,kavya.i@test.school,+91 98450 00001,Teacher,Science,PGT Physics,2019-06-01,full time",
    "EMP-0102,Lokesh,Rao,lokesh.r@test.school,,Accountant,Accounts,Senior accountant,2020-04-01,FULL_TIME",
    ",Mala,Sen,mala.s@test.school,,librarian,Library,,2021-07-15,",
    "EMP-0104,Nikhil,Das,nikhil.d@test.school,,ADMIN,,,,",
    "EMP-0101,Om,Prakash,om.p@test.school,,TEACHER,,,,"
  ].join("\n");

  it("is for administrators only", async () => {
    assert.equal((await uploadCsv("staff", csv, { as: h.tokens.office })).status, 403);
    assert.equal((await request("GET", `${I}/staff/template`, { as: h.tokens.principal })).status, 403);
  });

  it("creates accounts with their roles and codes, and sends no invitation", async () => {
    const emailsBefore = h.modules.outbox.email.length;
    const job = await runImport("staff", csv);
    assert.deepEqual([job.succeeded, job.skipped, job.failed], [3, 0, 2]);
    assert.match(job.rowErrors.find(e => e.row === 5).message, /role must be one of TEACHER/);
    assert.equal(job.rowErrors.find(e => e.row === 6).message, "Employee code EMP-0101 is also on row 2 of this file");
    assert.deepEqual(job.summary.accountsByRole, { TEACHER: 1, ACCOUNTANT: 1, LIBRARIAN: 1 });
    assert.equal(job.accountsCreated, 3);
    assert.equal(job.createdUserIds, undefined, "ids stay on the server");
    assert.equal(h.modules.outbox.email.length, emailsBefore, "no invitation yet");

    const { rows } = await h.pool.query(
      `SELECT u.email, u.role, coalesce(t.employee_code, s.employee_code) AS code,
              coalesce(t.department, s.department) AS department, coalesce(t.designation, s.designation) AS designation,
              coalesce(t.joining_date, s.joining_date)::text AS joined
         FROM users u LEFT JOIN teachers t ON t.user_id = u.id LEFT JOIN staff_members s ON s.user_id = u.id
        WHERE u.email IN ('kavya.i@test.school','lokesh.r@test.school','mala.s@test.school') ORDER BY u.email`
    );
    assert.deepEqual(rows[0], {
      email: "kavya.i@test.school",
      role: "TEACHER",
      code: "EMP-0101",
      department: "Science",
      designation: "PGT Physics",
      joined: "2019-06-01"
    });
    assert.equal(rows[1].code, "EMP-0102");
    assert.match(rows[2].code, /^STF21-\d{6}$/);
    world.staffImportId = job.id;
  });

  it("sends the invitations when the school chooses", async () => {
    const before = h.modules.outbox.email.length;
    const res = await post(`${I}/${world.staffImportId}/invitations`, {}, {}, 200);
    assert.equal(res.data.invited, 3);
    assert.equal(res.message, "3 invitations sent");
    const sent = h.modules.outbox.email
      .slice(before)
      .map(m => m.to)
      .sort();
    assert.deepEqual(sent, ["kavya.i@test.school", "lokesh.r@test.school", "mala.s@test.school"]);
  });

  it("skips people already in the school when the file comes again", async () => {
    const again = await runImport("staff", csv);
    assert.deepEqual([again.succeeded, again.skipped, again.failed], [0, 3, 2]);
    const none = await request("POST", `${I}/${again.id}/invitations`, { body: {} });
    assert.equal(none.status, 422);
  });
});

describe("migration imports: library books and opening stock (AUD-031)", () => {
  it("brings in each copy once, keeping its old number as the barcode, one catalogue entry per title", async () => {
    const csv = [
      "Acc No,Title,Author,ISBN,Publisher,Year,Category,Shelf,Price,Date of Purchase",
      "L-9001,Import Atlas,R. Mehta,978-81-7371-146-6,Universities Press,2001,Reference,A-1,450,2019-06-01",
      "L-9002,Import Atlas,R. Mehta,9788173711466,Universities Press,2001,Reference,A-1,450,2019-06-01",
      "L-9003,The Import Garden,S. Rao; K. Iyer,,,,Fiction,F-3,,",
      "L-9003,Another Book,,,,,,,,",
      "L-9004,,No Title,,,,,,,"
    ].join("\n");
    await post(`${I}/library-books`, {}, { as: h.tokens.office }, 403);
    const job = await runImport("library-books", csv);
    assert.deepEqual([job.succeeded, job.skipped, job.failed], [3, 0, 2]);
    assert.deepEqual(job.summary.library, { books: 2, copies: 3 });
    assert.match(job.rowErrors.find(e => e.row === 5).message, /also on row 4 of this file/);

    const atlas = (await get("/api/v1/library/books?search=Import%20Atlas")).data;
    assert.equal(atlas.length, 1);
    assert.equal(atlas[0].isbn, "9788173711466");
    const copy = (await get("/api/v1/library/copies?barcode=L-9002")).data[0];
    assert.match(copy.accessionNumber, /^ACC-\d{6}$/);
    assert.deepEqual([copy.bookId, copy.price, copy.acquiredOn], [atlas[0].id, 450, "2019-06-01"]);
    const garden = (await get("/api/v1/library/books?search=Import%20Garden")).data[0];
    assert.deepEqual(garden.authors, ["S. Rao", "K. Iyer"]);

    const again = await runImport("library-books", csv);
    assert.deepEqual([again.succeeded, again.skipped], [0, 3]);
  });

  it("adds stock items with their opening stock as one receipt each, dated as of the stock take", async () => {
    const csv = [
      "Item Code,Item Name,Group,UOM,Opening Stock,Rate,Min Qty,Store",
      "imp-nb-1,Import notebook,Import stationery,Nos,350,42.50,50,Store 1",
      "IMP-INK-1,Import ink,Import lab,ltr,2.5,300,,",
      "IMP-PEN-1,Import pen,Import stationery,PCS,2.5,10,,",
      "IMP-NB-1,Same code again,Import stationery,PCS,1,1,,"
    ].join("\n");
    await post(`${I}/inventory-stock`, {}, { as: h.tokens.accountant }, 403);
    const job = await runImport("inventory-stock", csv, { fields: { asOfDate: "2026-11-30" } });
    assert.deepEqual([job.succeeded, job.skipped, job.failed], [2, 0, 2]);
    assert.deepEqual(job.summary.openingStock, { items: 2, value: 15625, asOfDate: "2026-11-30" });
    assert.match(job.rowErrors.find(e => e.row === 4).message, /whole number for an item counted in PCS/);

    const [item] = (await get("/api/v1/inventory/items?search=IMP-NB-1")).data;
    assert.deepEqual(
      [item.unit, item.stockOnHand, item.averageUnitCost, item.reorderLevel, item.category.name],
      ["PCS", 350, 42.5, 50, "Import stationery"]
    );
    const [movement] = (await get(`/api/v1/inventory/movements?itemId=${item.id}`)).data;
    assert.deepEqual(
      [movement.type, movement.reference, movement.movementDate, movement.reason],
      ["RECEIPT", "OPENING-STOCK", "2026-11-30", "Opening stock"]
    );

    const again = await runImport("inventory-stock", csv, { fields: { asOfDate: "2026-11-30" } });
    assert.deepEqual([again.succeeded, again.skipped], [0, 2]);
  });
});

describe("migration imports: templates and the list", () => {
  it("offers each kind with a template whose example row passes a dry run", async () => {
    const types = await get(`${I}/types`);
    const slugs = types.data.map(t => t.slug);
    for (const slug of ["students", "staff", "fee-balances", "past-payments", "library-books", "inventory-stock"]) {
      assert.ok(slugs.includes(slug), slug);
    }
    for (const { slug } of types.data) {
      const template = await templateOf(slug);
      const uploaded = await uploadCsv(slug, template);
      assert.equal(uploaded.status, 201, `${slug}: ${JSON.stringify(uploaded.body)}`);
      assert.deepEqual(uploaded.body.data.missingRequired, [], slug);
      const dry = await post(`${I}/${uploaded.body.data.id}/dry-run`, {}, {}, 200);
      assert.deepEqual(dry.data.dryRun.rowErrors, [], `${slug}: ${JSON.stringify(dry.data.dryRun.rowErrors)}`);
      assert.equal(dry.data.dryRun.wouldCreate + dry.data.dryRun.wouldSkip, 1, slug);
      await del(`${I}/${uploaded.body.data.id}`);
    }
  });

  it("lists only the kinds the caller may import", async () => {
    const office = await get(`${I}?limit=100`, { as: h.tokens.office });
    assert.ok(office.data.every(job => job.type === "STUDENTS"));
    const admin = await get(`${I}?type=STAFF`);
    assert.ok(admin.data.length >= 2 && admin.data.every(job => job.type === "STAFF"));
    const hidden = await request("GET", `${I}/${world.staffImportId}`, { as: h.tokens.office });
    assert.equal(hidden.status, 404);
  });
});
