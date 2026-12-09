import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { h, world, request, get, post, patch, del, settleJobs } from "../helpers/harness.js";

/* Academics and data-integrity rules from the 2026-11 audit (WP-E1): optimistic concurrency
   (AUD-054). Uses its own class (Class 7), sections and students in the current year (world.y1). */

const A = "/api/v1/academics";
const U = "/api/v1/users";
const F = "/api/v1/finance";

const t = {};
const ifMatch = version => ({ headers: { "if-match": `"${version}"` } });
const inYear = year => ({ headers: { "x-academic-year-id": year.id } });

/* Run SQL as the database owner in a transaction that is rolled back; -> the error, if any */
const tryInDb = async (sql, params = []) => {
  const client = await h.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(sql, params);
    return null;
  } catch (error) {
    return error;
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
};
const refusedInDb = async (sql, params) => {
  const error = await tryInDb(sql, params);
  assert.equal(error?.code, "ZA409", `${sql} -> ${error?.message ?? "accepted"}`);
  return error;
};

/* Class levels are created once per school: reuse one a suite created already */
const ensureClass = async className => {
  const found = (await get(`${A}/classes?limit=100`)).data.find(c => c.className === className);
  return found ?? (await post(`${A}/classes`, { className })).data;
};

let admitted = 0;
const admit = async (section, { year = world.y1, profile = {}, user = {}, ...extra } = {}, expected = 201) => {
  admitted += 1;
  const res = await request("POST", `${U}/students`, {
    body: {
      user: {
        firstName: `Ein${admitted}`,
        lastName: "Tegrity",
        email: `e1-${admitted}@integrity.test.school`,
        ...user
      },
      profile,
      parents: [],
      noGuardianReason: "Test pupil",
      enrollment: { academicYearId: year.id, sectionId: section.id },
      ...extra
    }
  });
  assert.equal(res.status, expected, JSON.stringify(res.body));
  return res.body;
};

describe("WP-E1 setup", () => {
  it("creates Class 7 with sections, students, a subject and an exam paper", async () => {
    t.c7 = await ensureClass("Class 7");
    t.secA = (await post(`${A}/sections`, { classId: t.c7.id, sectionName: "E1A" })).data;
    t.secB = (await post(`${A}/sections`, { classId: t.c7.id, sectionName: "E1B" })).data;
    t.studentA1 = (await admit(t.secA)).data;
    t.studentA2 = (await admit(t.secA)).data;
    await post(`${A}/section-subjects`, { sectionId: t.secA.id, subjectId: world.math.id });
    await post(`${A}/section-subjects`, { sectionId: t.secB.id, subjectId: world.math.id });
    await post(`${A}/section-subjects`, { sectionId: t.secB.id, subjectId: world.english.id });
    t.exam = (
      await post(`${A}/exams`, {
        examName: "E1 Unit Test",
        examType: "INTERNAL",
        startDate: "2026-11-23",
        endDate: "2026-11-27"
      })
    ).data;
    t.paper = (
      await post(`${A}/exams/${t.exam.id}/papers`, {
        sectionId: t.secA.id,
        subjectId: world.math.id,
        maxMarks: 50,
        examDate: "2026-11-23"
      })
    ).data;
  });
});

describe("AUD-054 optimistic concurrency", () => {
  it("refuses a PATCH whose If-Match is not the record's version, with the current record", async () => {
    const read = (await get(`${U}/students/${t.studentA1.id}`)).data;
    assert.ok(read.updatedAt);

    const first = await patch(`${U}/students/${t.studentA1.id}`, { bloodGroup: "A+" }, ifMatch(read.updatedAt));
    assert.notEqual(first.data.updatedAt, read.updatedAt);

    /* A second user who opened the same version */
    const second = await request("PATCH", `${U}/students/${t.studentA1.id}`, {
      body: { bloodGroup: "B+", religion: "JAIN" },
      ...ifMatch(read.updatedAt)
    });
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, "VERSION_CONFLICT");
    assert.match(second.body.message, /Someone else changed this record after you opened it/);
    const [detail] = second.body.error.details;
    assert.equal(detail.field, "version");
    assert.equal(detail.current.bloodGroup, "A+");
    assert.equal(detail.current.updatedAt, first.data.updatedAt);
    assert.equal((await get(`${U}/students/${t.studentA1.id}`)).data.religion ?? null, null);

    /* With the current version it saves; W/ and no quotes are accepted too */
    await patch(
      `${U}/students/${t.studentA1.id}`,
      { religion: "JAIN" },
      { headers: { "if-match": `W/${first.data.updatedAt}` } }
    );
    /* Optional: no If-Match, no check (AR-E1-1); "*" is any version */
    await patch(`${U}/students/${t.studentA1.id}`, { category: "GENERAL" });
    await patch(`${U}/students/${t.studentA1.id}`, { category: "OBC" }, { headers: { "if-match": "*" } });
    await patch(`${U}/students/${t.studentA1.id}`, { category: "SC" }, { headers: { "if-match": "yesterday" } }, 400);
  });

  it("lets exactly one of several parallel edits of one version through", async () => {
    const read = (await get(`${U}/${t.studentA2.userId}`)).data;
    const results = await Promise.all(
      ["Ann", "Bea", "Cy", "Di"].map(middleName =>
        request("PATCH", `${U}/${t.studentA2.userId}`, { body: { middleName }, ...ifMatch(read.updatedAt) })
      )
    );
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409, 409, 409]);
    const winner = results.find(r => r.status === 200).body.data.middleName;
    assert.equal((await get(`${U}/${t.studentA2.userId}`)).data.middleName, winner);
  });

  it("gives a fee structure a new version when only its items change", async () => {
    const structure = (
      await post(`${F}/fee-structures`, {
        name: "E1 Versioned",
        classId: t.c7.id,
        items: [{ feeHeadId: world.tuition.id, amount: 100 }],
        installmentPlanIds: [world.termly.id],
        defaultInstallmentPlanId: world.termly.id
      })
    ).data;
    const changed = await patch(
      `${F}/fee-structures/${structure.id}`,
      { items: [{ feeHeadId: world.tuition.id, amount: 120 }] },
      ifMatch(structure.updatedAt)
    );
    assert.notEqual(changed.data.updatedAt, structure.updatedAt);
    const stale = await request("PATCH", `${F}/fee-structures/${structure.id}`, {
      body: { items: [{ feeHeadId: world.tuition.id, amount: 90 }] },
      ...ifMatch(structure.updatedAt)
    });
    assert.equal(stale.status, 409);
    assert.equal((await get(`${F}/fee-structures/${structure.id}`)).data.totalAmount, 120);
  });

  it("refuses marks saved over marks someone else saved after they were read", async () => {
    const entry = { studentId: t.studentA1.id, examPaperId: t.paper.id };
    /* Four teachers open the empty sheet and save at once: one wins */
    const results = await Promise.all(
      [11, 22, 33, 44].map(marksObtained =>
        request("POST", `${A}/marks/bulk`, { body: { marks: [{ ...entry, marksObtained, version: null }] } })
      )
    );
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409, 409, 409]);
    const loser = results.find(r => r.status === 409).body;
    assert.equal(loser.error.code, "VERSION_CONFLICT");
    assert.equal(loser.error.details[0].field, "marks.0");
    assert.match(loser.error.details[0].message, /was changed by someone else \(now \d\d\)/);

    const [saved] = (await get(`${A}/marks?examPaperId=${t.paper.id}`)).data;
    /* Saving over the version read works; the old version is refused afterwards */
    const next = await request("POST", `${A}/marks`, {
      body: { ...entry, marksObtained: 40, version: saved.updatedAt }
    });
    assert.equal(next.status, 200);
    const again = await request("POST", `${A}/marks`, {
      body: { ...entry, marksObtained: 41, version: saved.updatedAt }
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.details[0].field, "version");
    assert.equal(Number(again.body.error.details[0].current.marksObtained), 40);
    /* Without a version: last write wins, as before */
    await post(`${A}/marks`, { ...entry, marksObtained: 42 }, {}, 200);
  });

  it("refuses a register saved over one someone else saved after it was opened", async () => {
    /* A July school day (the school's DAILY mode then; earlier suites made some days holidays).
       It is past the edit window, so the admin gives an override reason. */
    const body = (date, status, version) => ({
      sectionId: t.secA.id,
      date,
      overrideReason: "E1 concurrency test",
      version,
      records: [t.studentA1, t.studentA2].map(s => ({ studentId: s.id, status }))
    });
    let date;
    let present;
    let absent;
    for (const candidate of ["2026-07-14", "2026-07-15", "2026-07-16", "2026-07-21", "2026-07-22"]) {
      const opened = (await get(`${A}/attendance/register?sectionId=${t.secA.id}&date=${candidate}`)).data;
      assert.equal(opened.taken, false);
      assert.equal(opened.version, null);
      [present, absent] = await Promise.all([
        request("POST", `${A}/attendance`, { body: body(candidate, "PRESENT", opened.version) }),
        request("POST", `${A}/attendance`, { body: body(candidate, "ABSENT", opened.version) })
      ]);
      date = candidate;
      if (!/cannot be recorded on/.test(present.body.message)) break;
    }
    assert.deepEqual([present.status, absent.status].sort(), [201, 409], JSON.stringify([present.body, absent.body]));
    const won = present.status === 201 ? present : absent;
    const lost = present.status === 201 ? absent : present;
    assert.equal(lost.body.error.code, "VERSION_CONFLICT");
    assert.match(lost.body.message, /saved this register after you opened it/);

    const reread = (await get(`${A}/attendance/register?sectionId=${t.secA.id}&date=${date}`)).data;
    assert.equal(reread.version, won.body.data.session.version);
    assert.ok(reread.students.every(s => s.status === (won === present ? "PRESENT" : "ABSENT")));
    /* The version the save returned is good for the next save */
    const retake = await request("POST", `${A}/attendance`, {
      body: body(date, "LATE", won.body.data.session.version)
    });
    assert.equal(retake.status, 200);
    const stale = await request("POST", `${A}/attendance`, {
      body: body(date, "PRESENT", won.body.data.session.version)
    });
    assert.equal(stale.status, 409);
    /* Removing a mark is a new version too */
    await request(
      "DELETE",
      `${A}/attendance/register/students/${t.studentA2.id}?sectionId=${t.secA.id}&date=${date}&overrideReason=E1`
    );
    const afterRemoval = await request("POST", `${A}/attendance`, {
      body: body(date, "PRESENT", retake.body.data.session.version)
    });
    assert.equal(afterRemoval.status, 409);
  });
});

describe("AUD-055 archived years: fee set-up, grants, class tests and transport", () => {
  after(async () => {
    /* Later suites see every year: leave this one editable, as found */
    if (t.y18?.archived) await request("DELETE", `${A}/academic-years/${t.y18.id}/archival`);
  });

  it("sets up 2018-19 with fees and an invoice, then archives it", async () => {
    t.y18 = (await post(`${A}/academic-years`, { startDate: "2018-06-01", endDate: "2019-03-31" })).data;
    t.sec18 = (await post(`${A}/sections`, { classId: t.c7.id, sectionName: "E1Z" }, inYear(t.y18))).data;
    t.old = (await admit(t.sec18, { year: t.y18 })).data;
    t.plan18 = (
      await post(
        `${F}/installment-plans`,
        { name: "E1 Once", installments: [{ name: "Annual", dueDate: "2018-07-01", sharePercent: 100 }] },
        inYear(t.y18)
      )
    ).data;
    t.structure18 = (
      await post(
        `${F}/fee-structures`,
        {
          name: "E1 Old Fees",
          classId: t.c7.id,
          items: [{ feeHeadId: world.tuition.id, amount: 500 }],
          installmentPlanIds: [t.plan18.id],
          defaultInstallmentPlanId: t.plan18.id
        },
        inYear(t.y18)
      )
    ).data;
    const issued = await post(`${F}/invoices/generation`, { feeStructureId: t.structure18.id });
    [t.arrears] = issued.data.invoices;
    assert.ok(t.arrears);
    t.concession = (await post(`${F}/concessions`, { name: "E1 Sibling", concessionType: "PERCENT", value: 10 })).data;

    await patch(`${A}/enrollments/${t.old.enrollment.id}`, { status: "LEFT" });
    await post(`${A}/academic-years/${t.y18.id}/archival`, {}, {}, 200);
    t.y18.archived = true;
  });

  it("refuses changes to the year's fee set-up, plans and grants with a clear message", async () => {
    const readOnly = /^Academic year 2018-19 is archived, so its .+ are read-only\. Restore the year to change them\.$/;
    /* New records named by the year header are refused by the header's check already */
    const archived = /^Academic year 2018-19 is archived/;
    const refused = async (method, url, body, options = {}) => {
      const res = await request(method, url, { body, ...options });
      assert.equal(res.status, 409, `${method} ${url}: ${JSON.stringify(res.body)}`);
      return res.body.message;
    };
    assert.match(
      await refused(
        "POST",
        `${F}/fee-structures`,
        {
          name: "E1 Late",
          classId: t.c7.id,
          items: [{ feeHeadId: world.tuition.id, amount: 1 }],
          installmentPlanIds: [t.plan18.id],
          defaultInstallmentPlanId: t.plan18.id
        },
        inYear(t.y18)
      ),
      archived
    );
    assert.match(await refused("PATCH", `${F}/fee-structures/${t.structure18.id}`, { name: "E1 Renamed" }), readOnly);
    assert.match(await refused("DELETE", `${F}/fee-structures/${t.structure18.id}`), readOnly);
    assert.match(
      await refused(
        "POST",
        `${F}/installment-plans`,
        { name: "E1 Twice", installments: [{ name: "One", dueDate: "2018-08-01", sharePercent: 100 }] },
        inYear(t.y18)
      ),
      archived
    );
    assert.match(await refused("PATCH", `${F}/installment-plans/${t.plan18.id}`, { name: "E1 Renamed" }), readOnly);
    assert.match(
      await refused("POST", `${F}/concession-grants`, {
        studentId: t.old.id,
        concessionId: t.concession.id,
        academicYearId: t.y18.id,
        reason: "late"
      }),
      readOnly
    );
    assert.match(
      await refused("POST", `${F}/invoices/generation`, { feeStructureId: t.structure18.id }),
      /^Academic year 2018-19 is archived, so no new invoices are issued for it\. Its existing invoices can still be paid\.$/
    );
  });

  it("still collects the year's arrears", async () => {
    const paid = await post(`${F}/invoices/${t.arrears.id}/payments`, { amount: 100, method: "CASH" });
    assert.equal(paid.data.invoice.balance, 400);
  });

  it("guards the tables in the database too, whatever writes them", async () => {
    const year = t.y18.id;
    await refusedInDb("UPDATE fee_structures SET name = name || '!' WHERE id = $1", [t.structure18.id]);
    await refusedInDb("UPDATE fee_structure_items SET amount = amount + 1 WHERE fee_structure_id = $1", [
      t.structure18.id
    ]);
    await refusedInDb("DELETE FROM fee_structure_plans WHERE fee_structure_id = $1", [t.structure18.id]);
    await refusedInDb("UPDATE installment_plans SET name = name || '!' WHERE id = $1", [t.plan18.id]);
    await refusedInDb("UPDATE plan_installments SET name = name || '!' WHERE installment_plan_id = $1", [t.plan18.id]);
    await refusedInDb(
      "INSERT INTO student_concessions (tenant_id, student_id, concession_id, academic_year_id) VALUES ($1, $2, $3, $4)",
      [h.tenant.id, t.old.id, t.concession.id, year]
    );
    await refusedInDb(
      "INSERT INTO student_installment_plans (tenant_id, student_id, academic_year_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [h.tenant.id, t.old.id, year]
    );
    /* The guard runs before the foreign keys are checked */
    await refusedInDb(
      `INSERT INTO transport_assignments (tenant_id, academic_year_id, student_id, route_id, stop_id, start_date)
       VALUES ($1, $2, $3, gen_random_uuid(), gen_random_uuid(), '2018-07-01')`,
      [h.tenant.id, year, t.old.id]
    );
    await refusedInDb(
      `INSERT INTO assessments (tenant_id, academic_year_id, bucket_id, section_id, subject_id, title, assessed_on, max_marks)
       VALUES ($1, $2, gen_random_uuid(), $3, $4, 'E1', '2018-07-01', 10)`,
      [h.tenant.id, year, t.sec18.id, world.math.id]
    );
    /* Money keeps moving: the arrears invoice can still change */
    assert.equal(await tryInDb("UPDATE invoices SET notes = 'E1' WHERE id = $1", [t.arrears.id]), null);
  });

  it("keeps an issued certificate as issued: cancelled, never edited or deleted", async () => {
    const { rows } = await h.pool.query("SELECT id FROM certificates WHERE status = 'ISSUED' LIMIT 1");
    assert.ok(rows.length, "the certificates suite issued some");
    const [{ id }] = rows;
    assert.match(
      (await refusedInDb("UPDATE certificates SET details = '{}'::jsonb WHERE id = $1", [id])).message,
      /cannot be changed once issued: cancel it and issue a new one/
    );
    await refusedInDb("DELETE FROM certificates WHERE id = $1", [id]);
    assert.equal(
      await tryInDb(
        "UPDATE certificates SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = 'E1' WHERE id = $1",
        [id]
      ),
      null
    );
  });
});

describe("AUD-053 section capacity", () => {
  it("admits exactly as many students as a section has seats, even all at once", async () => {
    t.full = (await post(`${A}/sections`, { classId: t.c7.id, sectionName: "E1C", capacity: 2 })).data;
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        request("POST", `${U}/students`, {
          body: {
            user: { firstName: `Cap${i}`, lastName: "Acity", email: `e1-cap-${i}@integrity.test.school` },
            parents: [],
            noGuardianReason: "Test pupil",
            enrollment: { academicYearId: world.y1.id, sectionId: t.full.id }
          }
        })
      )
    );
    assert.deepEqual(results.map(r => r.status).sort(), [201, 201, 409, 409, 409, 409, 409, 409, 409, 409]);
    const refused = results.find(r => r.status === 409).body;
    assert.equal(
      refused.message,
      "Class 7-E1C is full (2 of 2 seats taken). Choose another section, raise its capacity, or an administrator can place the student over capacity with a reason."
    );
    assert.equal(refused.error.details[0].field, "capacityOverrideReason");
    assert.deepEqual(refused.error.details[0].section, {
      id: t.full.id,
      name: "Class 7-E1C",
      capacity: 2,
      enrolled: 2
    });
    /* Nothing of a refused admission is kept */
    assert.equal((await get(`${A}/enrollments?sectionId=${t.full.id}`)).meta.total, 2);
    assert.equal((await get(`${U}/students?search=Acity&limit=100`)).meta.total, 2);
  });

  it("lets an administrator, and only an administrator, place a student over capacity with a reason", async () => {
    const body = reason => ({
      user: {
        firstName: "Over",
        lastName: `Cap${reason ? "R" : ""}`,
        email: `e1-over-${reason ? "r" : "x"}@integrity.test.school`
      },
      parents: [],
      noGuardianReason: "Test pupil",
      enrollment: {
        academicYearId: world.y1.id,
        sectionId: t.full.id,
        ...(reason && { capacityOverrideReason: reason })
      }
    });
    const staff = await request("POST", `${U}/students`, { body: body("Sibling of a pupil"), as: h.tokens.office });
    assert.equal(staff.status, 403);
    assert.match(staff.body.message, /only an administrator can place a student over its capacity/);
    const admitted = await post(`${U}/students`, body("Sibling of a pupil"));
    assert.equal(admitted.data.enrollment.capacityOverrideReason, "Sibling of a pupil");
    assert.equal(admitted.data.enrollment.capacityOverriddenBy, h.admin.id);
    assert.ok(admitted.data.enrollment.capacityOverriddenAt);
  });

  it("checks the seat on enrolment, on a move between sections and on a return to ACTIVE", async () => {
    /* A student in E1A moves into the full E1C */
    const [mover] = (await get(`${A}/enrollments?sectionId=${t.secA.id}`)).data;
    const move = await request("PATCH", `${A}/enrollments/${mover.id}`, { body: { sectionId: t.full.id } });
    assert.equal(move.status, 409);
    assert.match(move.body.message, /^Class 7-E1C is full \(3 of 2 seats taken\)/);
    const moved = await patch(`${A}/enrollments/${mover.id}`, { sectionId: t.full.id, capacityOverrideReason: "Twin" });
    assert.equal(moved.data.capacityOverrideReason, "Twin");
    await patch(`${A}/enrollments/${mover.id}`, { sectionId: t.secA.id });

    /* Leaving frees a seat (3 of 2 with the override: two leave); coming back needs one */
    const [leaver, other] = (await get(`${A}/enrollments?sectionId=${t.full.id}`)).data;
    await patch(`${A}/enrollments/${leaver.id}`, { status: "LEFT" });
    await patch(`${A}/enrollments/${other.id}`, { status: "LEFT" });
    const fourth = await admit(t.full);
    assert.equal(fourth.data.enrollment.capacityOverrideReason, null);
    const back = await request("PATCH", `${A}/enrollments/${leaver.id}`, { body: { status: "ACTIVE" } });
    assert.equal(back.status, 409);
  });
});

describe("AUD-059 dates", () => {
  const field = res => res.body.error.details?.[0]?.field;

  it("refuses a date of birth in the future or before 1900", async () => {
    for (const dob of ["2999-01-01", "1800-01-01"]) {
      const res = await admit(t.secA, { user: { dob } }, 400);
      assert.equal(res.error.details[0].field, "user.dob");
    }
    const account = await request("PATCH", `${U}/${t.studentA1.userId}`, { body: { dob: "2999-01-01" } });
    assert.equal(account.status, 400);
    assert.match(account.body.message, /dob cannot be in the future/);
  });

  it("admits a student of the class's usual age, give or take the school's tolerance", async () => {
    /* Class 7: 12 when 2026-27 starts (2026-06-01), 10 to 14 with the default 2 years */
    const young = await admit(t.secA, { user: { dob: "2020-01-01" } }, 422);
    assert.equal(young.error.details[0].field, "user.dob");
    assert.equal(
      young.message,
      "user.dob makes the student 6 on 1 Jun 2026, when 2026-27 starts; Class 7 takes students aged 10 to 14 (the school's admission age rule). Check the date of birth, or the class."
    );
    await admit(t.secA, { user: { dob: "2016-05-31" } });
    await admit(t.secA, { user: { dob: "2011-06-02" } });
    await admit(t.secA, { user: { dob: "2025-01-01" } }, 422);

    /* The school may widen it, or switch it off */
    assert.equal((await get(`${A}/enrollments/policy`)).data.ageToleranceYears, 2);
    await patch(`${A}/enrollments/policy`, { ageToleranceYears: 11 }, { as: h.tokens.office }, 403);
    await patch(`${A}/enrollments/policy`, { ageToleranceYears: null });
    await admit(t.secA, { user: { dob: "2020-01-01" } });
    /* Still at least 2 */
    await admit(t.secA, { user: { dob: "2025-01-01" } }, 422);
    await patch(`${A}/enrollments/policy`, { ageToleranceYears: 2 });
  });

  it("keeps an exam inside its academic year, and its papers inside the exam's dates", async () => {
    const outside = await request("POST", `${A}/exams`, {
      body: { examName: "E1 Outside", startDate: "2025-01-10", endDate: "2025-01-12" }
    });
    assert.equal(outside.status, 422);
    assert.equal(field(outside), "startDate");
    assert.match(outside.body.message, /must be within 2026-27 \(1 Jun 2026 to 31 Mar 2027\)/);
    const bulk = await request("POST", `${A}/exams/bulk`, {
      body: {
        exams: [{ examName: "E1 Fine" }, { examName: "E1 Late", startDate: "2027-03-30", endDate: "2027-04-02" }]
      }
    });
    assert.equal(bulk.status, 422);
    assert.equal(field(bulk), "exams.1.endDate");
    const edge = await post(`${A}/exams`, {
      examName: "E1 Whole Year",
      startDate: "2026-06-01",
      endDate: "2027-03-31"
    });
    await patch(`${A}/exams/${edge.data.id}`, { endDate: "2027-04-01" }, {}, 422);

    const paper = await request("POST", `${A}/exams/${t.exam.id}/papers`, {
      body: { sectionId: t.secB.id, subjectId: world.english.id, maxMarks: 20, examDate: "2026-12-10" }
    });
    assert.equal(paper.status, 422);
    assert.equal(field(paper), "examDate");
    assert.equal(
      paper.body.message,
      "examDate must be within E1 Unit Test's dates (23 Nov 2026 to 27 Nov 2026); 10 Dec 2026 is outside them"
    );
    await patch(`${A}/exams/${t.exam.id}/papers/${t.paper.id}`, { examDate: "2026-11-30" }, {}, 422);
    /* Moving the exam's dates past a paper is refused too */
    const shrink = await request("PATCH", `${A}/exams/${t.exam.id}`, { body: { startDate: "2026-11-24" } });
    assert.equal(shrink.status, 422);
    assert.match(shrink.body.message, /leaves 1 paper of this exam outside its dates \(sat on 23 Nov 2026\)/);
  });

  it("keeps homework due within its academic year", async () => {
    const body = dueDate => ({ sectionId: t.secA.id, subjectId: world.math.id, title: `E1 ${dueDate}`, dueDate });
    const late = await request("POST", `${A}/homework`, { body: body("2027-09-01") });
    assert.equal(late.status, 422);
    assert.equal(late.body.message, "dueDate must be on or before 31 Mar 2027, when 2026-27 ends");
    const last = await post(`${A}/homework`, body("2027-03-31"));
    await patch(`${A}/homework/${last.data.id}`, { dueDate: "2027-04-01" }, {}, 422);
  });
});

describe("AUD-060 exam rooms", () => {
  it("refuses a second sitting in a room at an overlapping time, whatever the section or exam", async () => {
    t.c8 = await ensureClass("Class 8");
    t.sec8 = (await post(`${A}/sections`, { classId: t.c8.id, sectionName: "E1R" })).data;
    await post(`${A}/section-subjects`, { sectionId: t.sec8.id, subjectId: world.english.id });
    await post(`${A}/section-subjects`, { sectionId: t.secA.id, subjectId: world.english.id });
    const paper = (sectionId, extra = {}) => ({
      sectionId,
      subjectId: world.english.id,
      maxMarks: 20,
      examDate: "2026-11-24",
      startTime: "09:30",
      endTime: "11:30",
      room: "Hall 1",
      ...extra
    });
    await post(`${A}/exams/${t.exam.id}/papers`, paper(t.secB.id));

    /* Another class, overlapping, the same room (spelt differently) */
    const clash = await request("POST", `${A}/exams/${t.exam.id}/papers`, {
      body: paper(t.sec8.id, { startTime: "10:00", endTime: "11:00", room: " hall  1" })
    });
    assert.equal(clash.status, 409);
    assert.match(
      clash.body.message,
      /^Room hall {2}1 is taken on 24 Nov 2026 from 09:30 to 11:30 by Class 7-E1B \(English, /
    );

    /* Back to back is fine; moving it into the taken time is not */
    const after = await post(
      `${A}/exams/${t.exam.id}/papers`,
      paper(t.sec8.id, { startTime: "11:30", endTime: "12:30" })
    );
    const moved = await request("PATCH", `${A}/exams/${t.exam.id}/papers/${after.data.id}`, {
      body: { startTime: "11:00" }
    });
    assert.equal(moved.status, 409);
    assert.match(moved.body.message, /^Room Hall 1 is taken/);

    /* Sections of one class sitting the same subject may share a hall */
    await post(`${A}/exams/${t.exam.id}/papers`, paper(t.secA.id));
  });
});

describe("AUD-061 promotion before the year ends", () => {
  const rosterOf = async (section, year) =>
    (await get(`${A}/enrollments?sectionId=${section.id}&limit=100`, inYear(year))).data;
  const statuses = rows => rows.map(e => e.status).sort();

  it("asks to confirm, then keeps the class in this year's registers until the new year is current", async () => {
    t.secP = (await post(`${A}/sections`, { classId: t.c8.id, sectionName: "E1P" })).data;
    t.secQ = (await post(`${A}/sections`, { classId: t.c8.id, sectionName: "E1Q" }, inYear(world.y2))).data;
    await admit(t.secP);
    await admit(t.secP);
    const bulk = { fromSectionId: t.secP.id, toAcademicYearId: world.y2.id, toSectionId: t.secQ.id };

    const unconfirmed = await request("POST", `${A}/enrollments/promotions/bulk`, { body: bulk });
    assert.equal(unconfirmed.status, 422);
    assert.equal(
      unconfirmed.body.message,
      "2026-27 runs until 31 Mar 2027. Promoting Class 8-E1P now enrols the students in 2027-28 and keeps them in Class 8-E1P (registers, marks, fees) until 2027-28 becomes the current year; it can be undone. Send confirmEarly: true to go ahead."
    );
    assert.equal(unconfirmed.body.error.details[0].field, "confirmEarly");

    const done = await post(`${A}/enrollments/promotions/bulk`, { ...bulk, confirmEarly: true });
    assert.equal(done.data.promoted, 2);
    assert.equal(done.data.deferred, true);
    assert.match(done.message, /They stay in their 2026-27 section until 2027-28 becomes the current year$/);
    t.batch = done.data.promotionBatchId;
    assert.deepEqual(statuses(await rosterOf(t.secP, world.y1)), ["ACTIVE", "ACTIVE"]);
    assert.deepEqual(statuses(await rosterOf(t.secQ, world.y2)), ["ACTIVE", "ACTIVE"]);
    /* The register still has them */
    const register = (await get(`${A}/attendance/register?sectionId=${t.secP.id}&date=2026-07-14`)).data;
    assert.equal(register.students.length, 2);

    const listed = await get(`${A}/enrollments/promotions?fromSectionId=${t.secP.id}`);
    assert.equal(listed.meta.total, 1);
    assert.deepEqual(listed.data[0].counts, { promoted: 2, repeated: 0, left: 0 });
    assert.equal(listed.data[0].undoneAt, null);
  });

  it("undoes a promotion as one action, exactly as before it ran", async () => {
    await request("DELETE", `${A}/enrollments/promotions/${t.batch}`, { as: h.tokens.office }).then(res =>
      assert.equal(res.status, 403)
    );
    const undone = await request("DELETE", `${A}/enrollments/promotions/${t.batch}`);
    assert.equal(undone.status, 200);
    assert.equal(undone.body.message, "Promotion undone: 2 new enrollments removed, 0 earlier enrollments reopened");
    assert.deepEqual(await rosterOf(t.secQ, world.y2), []);
    assert.deepEqual(statuses(await rosterOf(t.secP, world.y1)), ["ACTIVE", "ACTIVE"]);
    assert.equal((await request("DELETE", `${A}/enrollments/promotions/${t.batch}`)).status, 409);

    /* The same students can be promoted again */
    const again = await post(`${A}/enrollments/promotions/bulk`, {
      fromSectionId: t.secP.id,
      toAcademicYearId: world.y2.id,
      toSectionId: t.secQ.id,
      confirmEarly: true
    });
    assert.equal(again.data.promoted, 2);
    await request("DELETE", `${A}/enrollments/promotions/${again.data.promotionBatchId}`);
  });

  it("closes the old enrollment at once after the year has ended, and reopens it on undo", async () => {
    const pupil = (await admit(t.sec18, { year: t.y18 })).data;
    const promoted = await post(`${A}/enrollments/promotions`, {
      studentId: pupil.id,
      fromAcademicYearId: t.y18.id,
      toAcademicYearId: world.y1.id,
      toSectionId: t.secP.id
    });
    assert.equal(promoted.data.deferred, false);
    const old = (await rosterOf(t.sec18, t.y18)).find(e => e.studentId === pupil.id);
    assert.equal(old.status, "LEFT");

    const undone = await request("DELETE", `${A}/enrollments/promotions/${promoted.data.promotionBatchId}`);
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.equal(undone.body.data.reopened, 1);
    assert.equal((await rosterOf(t.sec18, t.y18)).find(e => e.studentId === pupil.id).status, "ACTIVE");
    assert.equal(
      (await rosterOf(t.secP, world.y1)).find(e => e.studentId === pupil.id),
      undefined
    );
  });
});

describe("AUD-052 deleting records created by mistake", () => {
  it("deletes an unused section, and names what blocks a used one", async () => {
    const mistake = (await post(`${A}/sections`, { classId: t.c8.id, sectionName: "E1X" })).data;
    await request("DELETE", `${A}/sections/${mistake.id}`, { as: h.tokens.office }).then(res =>
      assert.equal(res.status, 403)
    );
    const deleted = await request("DELETE", `${A}/sections/${mistake.id}`);
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    await get(`${A}/sections/${mistake.id}`, {}, 404);
    /* Its name is free again */
    const again = (await post(`${A}/sections`, { classId: t.c8.id, sectionName: "E1X" })).data;
    await request("DELETE", `${A}/sections/${again.id}`);

    const used = await request("DELETE", `${A}/sections/${t.secA.id}`);
    assert.equal(used.status, 409);
    assert.match(used.body.message, /^Section Class 7-E1A cannot be deleted: it is used by .*\d+ student enrollments/);
  });

  it("deletes an unused subject, class and academic year; refuses used and current ones", async () => {
    const subject = (await post(`${A}/subjects`, { subjectName: "E1 Mistake", subjectCode: "EMX" })).data;
    await del(`${A}/subjects/${subject.id}`);
    const usedSubject = await request("DELETE", `${A}/subjects/${world.math.id}`);
    assert.equal(usedSubject.status, 409);
    assert.match(usedSubject.body.message, /^Mathematics \(MA\) cannot be deleted: it is used by /);

    const usedClass = await request("DELETE", `${A}/classes/${t.c7.id}`);
    assert.equal(usedClass.status, 409);
    assert.match(usedClass.body.message, /^Class 7 cannot be deleted: it is used by .*sections/);
    /* A level nobody created yet: created by mistake, then deleted */
    const free = (await get(`${A}/classes/levels`)).data.find(level => !level.created);
    const klass = (await post(`${A}/classes`, { className: free.className })).data;
    /* An event naming it holds it (calendar_events.class_ids, AUD-135) */
    const event = (
      await post(`${A}/calendar/events`, {
        title: "E1 Mistake fair",
        eventType: "EVENT",
        category: "CULTURAL",
        startDate: "2026-07-14",
        classIds: [klass.id]
      })
    ).data;
    const heldByEvent = await request("DELETE", `${A}/classes/${klass.id}`);
    assert.equal(heldByEvent.status, 409);
    assert.match(heldByEvent.body.message, /cannot be deleted: it is used by 1 calendar events/);
    /* The database refuses it too (the trigger standing in for a foreign key), and an event
       naming a class that doesn't exist */
    await assert.rejects(h.pool.query("DELETE FROM classes WHERE id = $1", [klass.id]), { code: "23503" });
    await assert.rejects(
      h.pool.query("UPDATE calendar_events SET class_ids = ARRAY[gen_random_uuid()] WHERE id = $1", [event.id]),
      { code: "23503" }
    );
    /* A removed event still names it, as a removed row still holds a foreign key: gone for good, the class can go */
    await h.pool.query("DELETE FROM calendar_events WHERE id = $1", [event.id]);
    await del(`${A}/classes/${klass.id}`);

    const year = (await post(`${A}/academic-years`, { startDate: "2016-06-01", endDate: "2017-03-31" })).data;
    await request("DELETE", `${A}/academic-years/${year.id}`, { as: h.tokens.principal }).then(res =>
      assert.equal(res.status, 403)
    );
    await del(`${A}/academic-years/${year.id}`);
    const current = await request("DELETE", `${A}/academic-years/${world.y1.id}`);
    assert.equal(current.status, 409);
    assert.match(current.body.message, /is the current year and cannot be deleted/);
    const usedYear = await request("DELETE", `${A}/academic-years/${t.y18.id}`);
    assert.equal(usedYear.status, 409);
    assert.match(usedYear.body.message, /^Academic year 2018-19 cannot be deleted: it is used by /);
  });

  it("deletes a draft payroll run, never a finalized one", async () => {
    const P = "/api/v1/hr";
    /* A month with a salary in force (14-hr's, or one made here when that suite didn't run) */
    const salaries = await get(`${P}/employee-salaries?limit=100`, { as: h.tokens.accountant });
    if (!salaries.data.some(s => s.effectiveFrom <= "2026-07-01")) {
      await post(`${P}/employee-salaries`, {
        userId: world.teacher.userId,
        effectiveFrom: "2026-06-01",
        monthlyBasic: 1000
      });
    }
    const draft = await post(`${P}/payroll-runs`, { month: "2026-07" }, { as: h.tokens.accountant });
    const deleted = await request("DELETE", `${P}/payroll-runs/${draft.data.id}`, { as: h.tokens.accountant });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.message, "Draft payroll run for July 2026 deleted");
    await get(`${P}/payroll-runs/${draft.data.id}`, { as: h.tokens.accountant }, 404);
    const finalized = (await get(`${P}/payroll-runs?status=FINALIZED&limit=1`, { as: h.tokens.accountant })).data[0];
    if (finalized) {
      const refused = await request("DELETE", `${P}/payroll-runs/${finalized.id}`, { as: h.tokens.accountant });
      assert.equal(refused.status, 409);
      assert.match(refused.body.message, /is finalized; it can no longer be deleted/);
    }
  });
});

describe("AUD-056 publishing an announcement once", () => {
  const C = "/api/v1/communication";
  const mine = async (token, announcementId) =>
    (await get(`/api/v1/me/notifications?type=ANNOUNCEMENT&limit=100`, { as: token })).data.filter(
      n => n.data?.announcementId === announcementId
    );

  it("sends one notice per person however many times publish is pressed", async () => {
    const draft = (
      await post(`${C}/announcements`, { title: "E1 Once", body: "Sent once", audience: { roles: ["TEACHER"] } })
    ).data;
    const clicks = await Promise.all(
      [1, 2, 3].map(() => request("POST", `${C}/announcements/${draft.id}/publication`, { body: {} }))
    );
    assert.deepEqual(
      clicks.map(c => c.status),
      [200, 200, 200]
    );
    await settleJobs();
    assert.equal((await mine(h.tokens.teacher2, draft.id)).length, 1);

    /* Pressed again after it went out: nothing more is sent */
    const late = await post(`${C}/announcements/${draft.id}/publication`, {}, {}, 200);
    assert.equal(late.message, "Announcement already sent");
    await settleJobs();
    assert.equal((await mine(h.tokens.teacher2, draft.id)).length, 1);
    /* Scheduling a sent one is refused */
    await post(
      `${C}/announcements/${draft.id}/publication`,
      { publishAt: new Date(Date.now() + 3_600_000).toISOString() },
      {},
      409
    );
  });

  it("lets only one fan-out claim a publication, and a retry skip those already told", async () => {
    const draft = (
      await post(`${C}/announcements`, { title: "E1 Claim", body: "Claimed once", audience: { roles: ["TEACHER"] } })
    ).data;
    /* Within the few seconds a job may run early (AR-A2: a job that runs well before its time
       is queued again instead of publishing), so the workers below may publish it */
    const publishAt = new Date(Date.now() + 3_000).toISOString();
    await post(`${C}/announcements/${draft.id}/publication`, { publishAt }, {}, 200);
    const { announcementService } =
      await import("../../src/modules/communication/announcements/services/announcement.service.js");
    const job = { tenantId: h.tenant.id, announcementId: draft.id, publishAt: new Date(publishAt).toISOString() };
    /* Two workers run the job at once, then a retry */
    await h.inSchool(() => Promise.all([announcementService.fanOut(job), announcementService.fanOut(job)]));
    await h.inSchool(() => announcementService.fanOut(job));
    assert.equal((await mine(h.tokens.teacher2, draft.id)).length, 1);
    assert.equal((await get(`${C}/announcements/${draft.id}`)).data.status, "PUBLISHED");
  });
});
