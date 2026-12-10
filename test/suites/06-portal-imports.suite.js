import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, get, patch, del, settleJobs, uuid } from "../helpers/harness.js";

const A = "/api/v1/academics";
const U = "/api/v1/users";
const ME = "/api/v1/me";

describe("teacher record-level scope", () => {
  it("limits rosters and the student directory to the teacher's sections", async () => {
    const students = await get(`${U}/students`, { as: h.tokens.teacher });
    assert.deepEqual(students.data.map(s => s.id).sort(), [world.s1.id, world.s2.id].sort());
    await get(`${U}/students/${world.s3.id}`, { as: h.tokens.teacher }, 404);
    await get(`${A}/enrollments?sectionId=${world.s2A.id}`, { as: h.tokens.teacher }, 403);
    await get(`${A}/attendance/summary?sectionId=${world.s1A.id}`, { as: h.tokens.student1 }, 403);
  });

  it("searches students by name, numbers, email or current roll number, within the teacher's scope", async () => {
    const ids = async (search, as) =>
      (await get(`${U}/students?search=${encodeURIComponent(search)}`, { as })).data.map(s => s.id).sort();
    assert.deepEqual(await ids("fstudent1 lstudent1"), [world.s1.id]);
    assert.deepEqual(await ids(world.s3.admissionNumber.toLowerCase()), [world.s3.id]);
    assert.deepEqual(await ids(world.s2.studentCode), [world.s2.id]);
    assert.deepEqual(await ids("student2@test"), [world.s2.id]);
    /* s2's number was changed by hand to 1A-010 */
    assert.deepEqual(await ids("1A-010"), [world.s2.id]);
    /* Wildcards match literally */
    assert.deepEqual(await ids("%"), []);
    /* A teacher only finds students of their sections */
    assert.deepEqual(await ids("Fstudent", h.tokens.teacher), [world.s1.id, world.s2.id].sort());
    assert.deepEqual(await ids(world.s3.admissionNumber, h.tokens.teacher), []);
    await get(`${U}/students?search=${"x".repeat(101)}`, {}, 400);
  });
});

describe("portal (/me)", () => {
  it("returns the signed-in profile", async () => {
    const me = await get(ME, { as: h.tokens.student1 });
    assert.equal(me.data.role, "STUDENT");
    assert.equal(me.data.profile.id, world.s1.id);
    assert.equal(me.data.account.email, "student1@test.school");

    const staff = await get(ME, { as: h.tokens.principal });
    assert.match(staff.data.profile.employeeCode, /^STF/);
  });

  it("shows students only themselves and parents only their children", async () => {
    const self = await get(`${ME}/students`, { as: h.tokens.student1 });
    assert.deepEqual(
      self.data.map(s => s.id),
      [world.s1.id]
    );
    assert.equal(self.data[0].current.section, "Class 1-A");

    const children = await get(`${ME}/students`, { as: h.tokens.mother });
    assert.deepEqual(children.data.map(s => s.id).sort(), [world.s1.id, world.s2.id].sort());

    await get(`${ME}/students/${world.s2.id}/attendance`, { as: h.tokens.student1 }, 404);
    await get(`${ME}/students/${world.s3.id}/attendance`, { as: h.tokens.mother }, 404);
    await get(`${ME}/students`, { as: h.tokens.teacher }, 403);
  });

  it("gives each child's account id and the years they were enrolled in", async () => {
    const [child] = (await get(`${ME}/students`, { as: h.tokens.student1 })).data;
    assert.equal(child.userId, world.s1.userId);
    assert.deepEqual(
      child.years.map(y => [y.yearName, y.isCurrent, y.section, y.status]),
      [["2026-27", true, "Class 1-A", "ACTIVE"]]
    );
    assert.equal(child.years[0].academicYearId, world.y1.id);
  });

  it("opens only years the child was enrolled in, and keeps other years read-only", async () => {
    const as = h.tokens.mother;
    const next = { as, headers: { "x-academic-year-id": world.y2.id } };
    for (const page of [
      "timetable",
      "attendance",
      "report-cards",
      "admit-cards",
      "homework",
      "behaviour-remarks",
      "leave-requests"
    ]) {
      const res = await request("GET", `${ME}/students/${world.s1.id}/${page}`, next);
      assert.equal(res.status, 404, page);
      assert.equal(res.body.message, "Enrollment for this student in the academic year not found", page);
    }
    await get(`${ME}/students/${world.s1.id}/diary/days?from=2027-07-01&to=2027-07-31`, next, 404);
    /* The current year, named or not */
    await get(`${ME}/students/${world.s1.id}/homework`, { as, headers: { "x-academic-year-id": world.y1.id } });
    const refused = await request("PUT", `${ME}/students/${world.s1.id}/diary/signature`, {
      ...next,
      body: { date: "2026-07-06" }
    });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.message, "Academic year 2027-28 is read-only here: only the current year can be changed");
    /* Every family write is refused while another year is named, whatever the record */
    const nextYear = token => ({ as: token, headers: { "x-academic-year-id": world.y2.id } });
    const writes = [
      [
        "POST",
        `${ME}/students/${world.s1.id}/leave-requests`,
        as,
        { fromDate: "2026-07-06", reasonCategory: "ILLNESS", reason: "Fever" }
      ],
      ["POST", `${ME}/students/${world.s1.id}/leave-requests/${uuid()}/cancellation`, as, {}],
      ["POST", `${ME}/students/${world.s1.id}/behaviour-remarks/${uuid()}/acknowledgement`, as, undefined],
      ["POST", `${ME}/homework/${uuid()}/submission`, h.tokens.student1, { content: "My answer" }]
    ];
    for (const [method, url, token, body] of writes) {
      const res = await request(method, url, { ...nextYear(token), body });
      assert.equal(res.status, 409, url);
      assert.equal(res.body.message, refused.body.message, url);
    }
    /* A header naming no year is refused like everywhere else */
    const unknown = await request("POST", `${ME}/homework/${uuid()}/submission`, {
      as: h.tokens.student1,
      headers: { "x-academic-year-id": uuid() },
      body: { content: "x" }
    });
    assert.equal(unknown.status, 422);
    /* Another family's child stays 404 before any year check */
    await get(`${ME}/students/${world.s3.id}/timetable`, { as, headers: { "x-academic-year-id": world.y1.id } }, 404);
  });

  it("gives families the fee statement in the school's currency", async () => {
    const statement = await get(`${ME}/students/${world.s2.id}/fees`, { as: h.tokens.mother });
    assert.equal(statement.data.currency, "INR");
    await get("/api/v1/administration/settings", { as: h.tokens.mother }, 403);
  });

  it("shows attendance, timetable, calendar and published report cards", async () => {
    const attendance = await get(`${ME}/students/${world.s2.id}/attendance?from=2026-07-06&to=2026-07-11`, {
      as: h.tokens.mother
    });
    assert.equal(attendance.data.percentage, 25);

    const timetable = await get(`${ME}/students/${world.s1.id}/timetable`, { as: h.tokens.student1 });
    assert.equal(timetable.data.section.name, "Class 1-A");

    const calendar = await get(`${ME}/calendar?from=2026-07-01&to=2026-07-31`, { as: h.tokens.mother });
    assert.equal(calendar.meta.total, 2);

    const cards = await get(`${ME}/students/${world.s1.id}/report-cards`, { as: h.tokens.student1 });
    assert.equal(cards.data.reports.length, 1, "only the published Mid Term");
    assert.equal(cards.data.reports[0].exam.examName, "Mid Term");
  });

  it("gives teachers their timetable and sections", async () => {
    const timetable = await get(`${ME}/teaching/timetable`, { as: h.tokens.teacher });
    assert.equal(timetable.data.weeklyLessons, 2);
    const sections = await get(`${ME}/teaching/sections`, { as: h.tokens.teacher });
    assert.deepEqual(
      sections.data.map(s => [s.section, s.isClassTeacher]),
      [["Class 1-A", true]]
    );
  });
});

describe("CSV student import", () => {
  const upload = (csv, as = h.tokens.office) => {
    const form = new FormData();
    form.append("file", new Blob([csv], { type: "text/csv" }), "students.csv");
    return request("POST", "/api/v1/administration/imports/students", { as, form });
  };

  it("offers a template whose own example row imports as it is (AUD-116)", async () => {
    const template = await request("GET", "/api/v1/administration/imports/students/template", { as: h.tokens.office });
    assert.equal(template.status, 200);
    const text = template.buffer.toString();
    assert.match(text, /^firstName,middleName,lastName,email/);
    assert.match(text.split("\r\n")[0], /,category,religion,.*,noGuardianReason$/);

    /* As many cells as columns, and the row passes the row validator (empty cells are left out, as on import) */
    const [header, sample, end] = text.split("\r\n");
    assert.equal(end, "");
    const columns = header.split(",");
    const cells = sample.split(",");
    assert.equal(cells.length, columns.length);
    const { studentRowSchema } =
      await import("../../src/modules/administration/imports/definitions/students.definition.js");
    const row = Object.fromEntries(columns.map((column, i) => [column, cells[i] === "" ? undefined : cells[i]]));
    const parsed = studentRowSchema.safeParse(row);
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));

    /* Uploaded unchanged: every field maps and the preview accepts the row (Class 1-A exists) */
    const uploaded = await upload(text);
    assert.equal(uploaded.status, 201);
    assert.deepEqual(uploaded.body.data.missingRequired, []);
    assert.deepEqual(uploaded.body.data.preview, [{ row: 2, ok: true }]);
    await request("DELETE", `/api/v1/administration/imports/${uploaded.body.data.id}`, { as: h.tokens.office });
  });

  const startImport = id => request("POST", `/api/v1/administration/imports/${id}/start`, { as: h.tokens.office });

  it("imports good rows and reports bad ones", async () => {
    const csv = [
      "First Name,Last Name,Email,Admission Number,Class Name,Section Name,Parent First Name,Parent Last Name,Parent Email,Parent Relation,PEN,APAAR ID,No Guardian Reason",
      "Ira,Shah,ira@test.school,ADM-100,Class 1,a,Neel,Shah,neel@test.school,father,2024 0000 901,,",
      "Kabir,Rao,kabir@test.school,ADM-101,Class 1,A,Meera,Rao,mother@test.school,MOTHER,,123400009012,",
      "Bad,Email,not-an-email,ADM-102,Class 1,A,,,,,,,Records pending",
      "No,Section,nosection@test.school,ADM-103,Class 9,Z,,,,,,,Records pending",
      /* Ira's email, admitted two rows up */
      "Dup,Email,ira@test.school,ADM-104,Class 1,A,,,,,,,Records pending"
    ].join("\n");

    const uploaded = await upload(csv);
    assert.equal(uploaded.status, 201);
    assert.equal(
      uploaded.body.message,
      "students.csv: 5 rows, 13 columns. 12 of 26 fields matched to columns; all required fields are mapped. Review the mapping, then start the import."
    );
    assert.equal(uploaded.body.data.status, "MAPPING");
    /* The preview checks the first rows before anything is written: the last repeats the
       first row's email for someone else */
    assert.deepEqual(
      uploaded.body.data.preview.map(r => r.ok),
      [true, true, false, false, false]
    );

    const accepted = await startImport(uploaded.body.data.id);
    assert.equal(accepted.status, 202);
    assert.equal(accepted.body.message, "Import accepted: 5 rows queued");
    assert.match(accepted.headers.get("location"), /\/api\/v1\/administration\/imports\/[0-9a-f]{24}$/);
    assert.equal((await startImport(uploaded.body.data.id)).status, 409, "starts once");

    await settleJobs();
    const job = await get(`/api/v1/administration/imports/${accepted.body.data.id}`, { as: h.tokens.office });
    assert.equal(job.data.status, "COMPLETED");
    assert.equal(job.data.succeeded, 2);
    assert.equal(job.data.failed, 3);
    assert.deepEqual(
      job.data.rowErrors.map(e => e.row),
      [4, 5, 6]
    );
    assert.match(job.data.rowErrors[0].message, /email must be a valid email/);
    assert.match(job.data.rowErrors[1].message, /No section Class 9-Z/);
    assert.match(job.data.rowErrors[2].message, /already exists/);
    /* Government ids land on the profile (spaces in a PEN are dropped), encrypted (AUD-065) */
    const { decryptField } = await import("../../src/common/crypto/fieldEncryption.js");
    const ids = await h.pool.query(
      "SELECT u.email, s.pen, s.apaar_id FROM students s JOIN users u ON u.id = s.user_id WHERE u.email IN ('ira@test.school', 'kabir@test.school') ORDER BY u.email"
    );
    assert.ok(ids.rows.every(r => [r.pen, r.apaar_id].every(v => v === null || v.startsWith("enc:v1:"))));
    assert.deepEqual(
      ids.rows.map(r => [r.email, decryptField(r.pen), decryptField(r.apaar_id)]),
      [
        ["ira@test.school", "20240000901", null],
        ["kabir@test.school", null, "123400009012"]
      ]
    );

    /* Kabir joined his existing mother */
    const children = await get(`${ME}/students`, { as: h.tokens.mother });
    assert.equal(children.data.length, 3);

    const list = await get("/api/v1/administration/imports?status=COMPLETED", { as: h.tokens.office });
    assert.equal(list.meta.total, 1);
    assert.equal(list.data[0].rowErrors, undefined);
  });

  it("needs a parent or the reason there is none (AUD-136), and takes middle name, category and religion", async () => {
    const csv = [
      "First Name,Middle Name,Last Name,Email,Date of Birth,Category,Religion,Class,Section,Parent Email,Why No Guardian",
      /* no parent and no reason */
      "Tara,,Sen,,2020-05-10,,,Class 1,A,,",
      /* a reason and a parent: one or the other */
      "Uma,,Sen,,2020-05-10,,,Class 1,A,mother@test.school,Ward of the state",
      /* not a date: one message, not "in the future" too */
      "Vani,,Sen,,31/02/2015,,,Class 1,A,,Ward of the state",
      'Neha,Rani,Bose,neha.bose@test.school,2019-05-10,obc,Hindu,Class 2,A,,"Ward of the state, papers pending"',
      "Bad,,Code,,2020-05-10,Backward,Pagan,Class 1,A,,Ward of the state"
    ].join("\n");
    const uploaded = await upload(csv);
    assert.equal(uploaded.status, 201);
    const { preview } = uploaded.body.data;
    assert.deepEqual(
      preview.map(r => r.ok),
      [false, false, false, true, false]
    );
    assert.match(preview[0].message, /noGuardianReason is required when the row names no parent/);
    assert.match(preview[1].message, /noGuardianReason must be empty when the row names a parent/);
    assert.match(preview[2].message, /dob must be a valid date \(YYYY-MM-DD\)/);
    assert.doesNotMatch(preview[2].message, /future/);
    assert.match(preview[4].message, /category/);
    assert.match(preview[4].message, /religion/);

    const accepted = await startImport(uploaded.body.data.id);
    assert.equal(accepted.status, 202);
    await settleJobs();
    const job = await get(`/api/v1/administration/imports/${accepted.body.data.id}`, { as: h.tokens.office });
    assert.equal(job.data.succeeded, 1);
    const { decryptField } = await import("../../src/common/crypto/fieldEncryption.js");
    const {
      rows: [neha]
    } = await h.pool.query(
      "SELECT u.middle_name, s.category, s.religion, s.description FROM students s JOIN users u ON u.id = s.user_id WHERE u.first_name = 'Neha' AND u.last_name = 'Bose'"
    );
    assert.deepEqual(
      [neha.middle_name, decryptField(neha.category), decryptField(neha.religion)],
      ["Rani", "OBC", "HINDU"]
    );
    assert.match(neha.description, /No parent or guardian on record: Ward of the state, papers pending/);
  });

  it("matches the school's own column names to the form fields", async () => {
    const csv = [
      "Student First Name,Surname,E-mail,Pupil Code,Grade,Div,Father's Email,Notes",
      "Zoya,Khan,zoya@test.school,ADM-300,Class 1,A,,quiet"
    ].join("\n");
    const uploaded = (await upload(csv)).body.data;
    const columnOf = field => uploaded.fields.find(f => f.field === field).column;
    assert.equal(columnOf("firstName"), "Student First Name");
    assert.equal(columnOf("lastName"), "Surname");
    assert.equal(columnOf("email"), "E-mail");
    assert.equal(columnOf("className"), "Grade");
    assert.equal(columnOf("sectionName"), "Div");
    assert.equal(columnOf("parentEmail"), "Father's Email");
    /* Admission numbers are generated: a column with one stays unmapped */
    assert.deepEqual(uploaded.missingRequired, []);
    assert.equal(
      uploaded.fields.find(f => f.field === "admissionNumber"),
      undefined
    );
    assert.deepEqual(
      uploaded.columns.find(c => c.header === "Pupil Code"),
      {
        header: "Pupil Code",
        mapped: false,
        samples: ["ADM-300"]
      }
    );

    const path = `/api/v1/administration/imports/${uploaded.id}`;
    /* Email is optional (AUD-013); the section is not */
    assert.deepEqual(
      (await patch(path, { mapping: { email: null } }, { as: h.tokens.office })).data.missingRequired,
      []
    );
    const unmapped = await patch(path, { mapping: { email: "E-mail", sectionName: null } }, { as: h.tokens.office });
    assert.deepEqual(unmapped.data.missingRequired, ["sectionName"]);
    const blocked = await startImport(uploaded.id);
    assert.equal(blocked.status, 422);
    assert.equal(blocked.body.message, "Map these required fields to a column first: Section");

    const twice = await request("PATCH", path, {
      as: h.tokens.office,
      body: { mapping: { email: "Surname" } }
    });
    assert.equal(twice.status, 422);
    assert.equal(twice.body.message, 'Column "Surname" is mapped to both lastName and email');
    const ghost = await request("PATCH", path, { as: h.tokens.office, body: { mapping: { email: "Roll" } } });
    assert.equal(ghost.body.message, 'The file has no column named "Roll"');
    /* admissionNumber is a field only when the upload keeps old numbers (AUD-031) */
    const retired = await request("PATCH", path, {
      as: h.tokens.office,
      body: { mapping: { admissionNumber: "Pupil Code" } }
    });
    assert.equal(retired.status, 422);
    assert.equal(retired.body.message, 'This import has no field "admissionNumber"');

    const fixed = await patch(path, { mapping: { sectionName: "Div", parentEmail: null } }, { as: h.tokens.office });
    assert.equal(fixed.message, "Mapping updated: 5 of 26 fields matched to columns; all required fields are mapped");
    /* No parent and no reason (AUD-136): the Notes column has to say why there is none */
    assert.equal(fixed.data.preview[0].ok, false);
    assert.match(fixed.data.preview[0].message, /noGuardianReason is required when the row names no parent/);
    const reasoned = await patch(path, { mapping: { noGuardianReason: "Notes" } }, { as: h.tokens.office });
    assert.deepEqual(reasoned.data.preview, [{ row: 2, ok: true }]);

    /* Not wanted after all */
    const cancelled = await del(path, { as: h.tokens.office });
    assert.equal(cancelled.data.status, "CANCELLED");
    assert.equal((await startImport(uploaded.id)).status, 409);
  });

  it("accepts a mapping with the upload", async () => {
    const form = new FormData();
    form.append(
      "file",
      new Blob(["Given,Family,Mail,Adm,Std,Sec\nVed,Iyer,ved@test.school,ADM-301,Class 1,A"], { type: "text/csv" }),
      "s.csv"
    );
    form.append(
      "mapping",
      JSON.stringify({
        firstName: "Given",
        lastName: "Family",
        email: "Mail",
        className: "Std",
        sectionName: "Sec"
      })
    );
    const res = await request("POST", "/api/v1/administration/imports/students", { as: h.tokens.office, form });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.data.missingRequired, []);

    const bad = new FormData();
    bad.append("file", new Blob(["a\n1"], { type: "text/csv" }), "s.csv");
    bad.append("mapping", "{not json");
    assert.equal(
      (await request("POST", "/api/v1/administration/imports/students", { as: h.tokens.office, form: bad })).status,
      400
    );
    await del(`/api/v1/administration/imports/${res.body.data.id}`, { as: h.tokens.office });
  });

  it("rejects unreadable uploads up front", async () => {
    const empty = await upload("First Name\n");
    assert.equal(empty.status, 400);
    assert.equal(empty.body.message, "The CSV file has no data rows");

    const noFile = await request("POST", "/api/v1/administration/imports/students", {
      as: h.tokens.office,
      form: new FormData()
    });
    assert.equal(noFile.status, 400);

    const teacher = await upload("firstName\nx\n", h.tokens.teacher);
    assert.equal(teacher.status, 403);
  });
});
