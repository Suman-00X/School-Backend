import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, get, patch, post, del } from "../helpers/harness.js";
import { pdfPlainText } from "../helpers/pdf.js";

/* NEP 2020 options a school opts into (academics/nep-policy): the Holistic Progress Card
   (academics/holistic-progress) and the UDISE+ / APAAR student files
   (reports/government-exports). Uses Class 1-A (Foundational stage) and the Mid Term.
   Leaves everything switched on for the API matrix. */

const A = "/api/v1/academics";
const U = "/api/v1/users";
const POLICY = `${A}/nep-policy`;
const GOV = "/api/v1/reports/government-exports";

const t = {};
const inYear = () => ({ headers: { "x-academic-year-id": world.exam.academicYearId } });
const card = (studentId = world.s1.id) => `${A}/holistic-progress/exams/${world.exam.id}/students/${studentId}`;
const sheet = () => `${A}/holistic-progress/exams/${world.exam.id}/sections/${world.s1A.id}`;

describe("NEP policy", () => {
  it("starts with everything off; teachers can read it, only management changes it", async () => {
    const policy = (await get(POLICY)).data;
    assert.equal(policy.holisticProgressCard, false);
    assert.equal(policy.udiseExport, false);
    assert.equal(policy.apaarExport, false);
    assert.deepEqual(policy.hpcStages, ["FOUNDATIONAL", "PREPARATORY", "MIDDLE"]);
    assert.equal(policy.stages.length, 4);

    assert.equal((await request("GET", POLICY, { as: h.tokens.teacher })).status, 200);
    const byTeacher = await request("PATCH", POLICY, { as: h.tokens.teacher, body: { holisticProgressCard: true } });
    assert.equal(byTeacher.status, 403);
  });

  it("keeps the features closed while off (409, after 404s)", async () => {
    const off = await request("GET", card());
    assert.equal(off.status, 409);
    assert.match(off.body.message, /not opted for the Holistic Progress Card/);
    assert.equal((await request("GET", `${GOV}/udise`, inYear())).status, 409);
    assert.equal((await request("GET", `${GOV}/apaar`, inYear())).status, 409);
    /* An unknown student is still 404 */
    const unknown = await request("GET", card("7d0e5f3c-3b1a-4c2e-9f4d-2a6b8c1d0e9f"));
    assert.equal(unknown.status, 404);
  });

  it("needs a UDISE code for the UDISE+ export and a stage for the card", async () => {
    const noCode = await request("PATCH", POLICY, { body: { udiseExport: true } });
    assert.equal(noCode.status, 422);
    assert.match(noCode.body.message, /11-digit UDISE code/);
    const badCode = await request("PATCH", POLICY, { body: { udiseCode: "12345" } });
    assert.equal(badCode.status, 400);
    const noStage = await request("PATCH", POLICY, { body: { holisticProgressCard: true, hpcStages: [] } });
    assert.equal(noStage.status, 422);
  });

  it("opts in, by the principal", async () => {
    const res = await patch(
      POLICY,
      {
        holisticProgressCard: true,
        hpcStages: ["MIDDLE", "PREPARATORY"],
        udiseExport: true,
        apaarExport: true,
        udiseCode: "09123456789"
      },
      { as: h.tokens.principal }
    );
    /* Stored in school order */
    assert.deepEqual(res.data.hpcStages, ["PREPARATORY", "MIDDLE"]);
    assert.equal(res.data.udiseCode, "09123456789");
    /* The code can't be cleared while the export needs it */
    assert.equal((await request("PATCH", POLICY, { body: { udiseCode: null } })).status, 422);
  });
});

describe("Holistic Progress Card", () => {
  it("is refused for a class whose stage the policy leaves out", async () => {
    const res = await request("GET", card());
    assert.equal(res.status, 409);
    assert.match(res.body.message, /not used for Class 1: the NEP policy has it for Preparatory, Middle/);
    await patch(POLICY, { hpcStages: ["FOUNDATIONAL", "PREPARATORY", "MIDDLE"] });
  });

  it("lists the section with the exam's subjects and the Foundational levels", async () => {
    const res = (await get(sheet())).data;
    assert.equal(res.stage.stage, "FOUNDATIONAL");
    assert.deepEqual(
      res.stage.levels.map(l => l.label),
      ["Stream", "Mountain", "Sky"]
    );
    const subjectIds = res.subjects.map(s => s.id);
    assert.ok(subjectIds.includes(world.math.id) && subjectIds.includes(world.english.id));
    assert.ok(res.students.some(s => s.studentId === world.s1.id));
    assert.equal(res.summary.complete, 0);
    t.subjects = res.subjects;
  });

  it("saves a student's card and shows it beside the result and attendance", async () => {
    const body = {
      subjects: [
        {
          subjectId: world.math.id,
          awareness: "PROFICIENT",
          sensitivity: "BEGINNER",
          creativity: "ADVANCED",
          selfAssessment: "PROFICIENT",
          peerAssessment: "PROFICIENT",
          remark: "Counts confidently to 100"
        },
        ...t.subjects
          .filter(s => s.id !== world.math.id)
          .map(s => ({ subjectId: s.id, awareness: "BEGINNER", sensitivity: "BEGINNER", creativity: "BEGINNER" }))
      ],
      interests: "Drawing and football",
      strengths: "Curious, helps classmates",
      areasToImprove: "Reading aloud",
      teacherRemark: "A cheerful term",
      parentFeedback: "Reads at home every night"
    };
    const saved = (await request("PUT", card(), { body })).body.data;
    const math = saved.subjects.find(s => s.subject.id === world.math.id);
    assert.equal(math.entry.creativity, "ADVANCED");
    assert.equal(math.entry.remark, "Counts confidently to 100");
    assert.equal(saved.interests, "Drawing and football");
    assert.equal(saved.school.udiseCode, "09123456789");
    assert.ok(saved.attendance && typeof saved.attendance.workingDays === "number");
    assert.ok("academic" in saved);

    const list = (await get(sheet())).data;
    const row = list.students.find(s => s.studentId === world.s1.id);
    assert.equal(row.complete, true);
    assert.equal(list.summary.complete, 1);

    /* PUT replaces: a second save without reflections clears them */
    const again = (await request("PUT", card(), { body: { subjects: body.subjects } })).body.data;
    assert.equal(again.parentFeedback, null);
    await request("PUT", card(), { body });
  });

  it("rejects subjects the section doesn't sit, repeats and unknown levels", async () => {
    const other = await request("PUT", card(), {
      body: { subjects: [{ subjectId: "7d0e5f3c-3b1a-4c2e-9f4d-2a6b8c1d0e9f", awareness: "BEGINNER" }] }
    });
    assert.equal(other.status, 422);
    const twice = await request("PUT", card(), {
      body: { subjects: [{ subjectId: world.math.id }, { subjectId: world.math.id }] }
    });
    assert.equal(twice.status, 400);
    const level = await request("PUT", card(), {
      body: { subjects: [{ subjectId: world.math.id, awareness: "EXPERT" }] }
    });
    assert.equal(level.status, 400);
  });

  it("prints a PDF", async () => {
    const res = await request("GET", `${card()}/pdf`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    assert.equal(res.buffer.subarray(0, 4).toString(), "%PDF");
    const text = pdfPlainText(res.buffer);
    assert.ok(text.includes("Fstudent1 Lstudent1"), text);
  });

  it("is for the section's class teacher among teachers; office staff read only", async () => {
    const section = (await get(`${A}/sections/${world.s1A.id}`)).data;
    if (section.classTeacherId !== world.teacher2.id)
      assert.equal((await request("GET", card(), { as: h.tokens.teacher2 })).status, 403);
    if (section.classTeacherId === world.teacher.id)
      assert.equal((await request("GET", card(), { as: h.tokens.teacher })).status, 200);
    assert.equal((await request("GET", card(), { as: h.tokens.office })).status, 200);
    const write = await request("PUT", card(), { as: h.tokens.office, body: { subjects: [] } });
    assert.equal(write.status, 403);
  });
});

describe("UDISE+ and APAAR files", () => {
  it("takes PEN, APAAR id and consent on the student profile (unique per school)", async () => {
    const bad = await request("PATCH", `${U}/students/${world.s1.id}`, { body: { pen: "12" } });
    assert.equal(bad.status, 400);
    const res = await patch(`${U}/students/${world.s1.id}`, {
      pen: "20240000001",
      apaarId: "123456789012",
      apaarConsentOn: "2026-07-01",
      motherTongue: "Hindi"
    });
    assert.equal(res.data.apaarId, "123456789012");
    const taken = await request("PATCH", `${U}/students/${world.s2.id}`, { body: { pen: "20240000001" } });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.message, "Another student already has the PEN 20240000001");
    await patch(`${U}/students/${world.s2.id}`, { pen: "20240000002", apaarConsentOn: "2026-07-02" });
    /* null clears, and so does an emptied field */
    assert.equal((await patch(`${U}/students/${world.s2.id}`, { pen: null })).data.pen, null);
    await patch(`${U}/students/${world.s2.id}`, { pen: "20240000002" });
    assert.equal((await patch(`${U}/students/${world.s2.id}`, { pen: "" })).data.pen, null);
  });

  it("reports readiness", async () => {
    const res = (await get(`${GOV}/readiness?sectionId=${world.s1A.id}`, inYear())).data;
    assert.ok(res.students >= 2);
    assert.equal(res.udiseCode, "09123456789");
    assert.ok(res.apaar.generated >= 1);
    assert.ok(res.apaar.consentGiven >= 1);
    assert.ok(res.missing.some(m => m.key === "pen"));
    assert.ok(Array.isArray(res.gaps));
  });

  it("downloads the UDISE+ file with the exam's result, and the APAAR pending list", async () => {
    const udise = await request(
      "GET",
      `${GOV}/udise?format=csv&sectionId=${world.s1A.id}&examId=${world.exam.id}`,
      inYear()
    );
    assert.equal(udise.status, 200, udise.buffer.toString().slice(0, 300));
    const csv = udise.buffer.toString();
    /* The DCF 2025-26 layout: field numbers as headers, codes as values */
    assert.match(
      csv,
      /^\uFEFFAcademic Year,UDISE Code of School,Grade\/Class,Section,Section Roll No\.,Student National Code \(PEN\),4\.1\.1 Name of the Student/
    );
    assert.match(csv, /4\.5\.1 \(a\) Result/);
    assert.match(csv, /4\.5\.2 No\. of Days Child Attended School/);
    assert.match(csv, /09123456789/);
    assert.match(csv, /20240000001/);
    /* Mother tongue "Hindi" -> language code 04; what is missing in the last column */
    assert.match(csv, /,04,/);
    assert.match(csv, /4\.1\.3 Date of Birth \(DD\/MM\/YYYY\)/);
    assert.match(csv, /Date of birth missing/);

    const xlsx = await request("GET", `${GOV}/udise?sectionId=${world.s1A.id}`, inYear());
    assert.equal(xlsx.status, 200);
    assert.equal(xlsx.buffer.subarray(0, 2).toString(), "PK");

    const pending = (
      await request("GET", `${GOV}/apaar?format=csv&pending=true&sectionId=${world.s1A.id}`, inYear())
    ).buffer.toString();
    assert.doesNotMatch(pending, /123456789012/);
    assert.match(pending, /Consent given, id pending|Consent pending/);
    /* The APAAR portal's mandatory fields, in its order */
    assert.match(
      pending,
      /PEN \(UDISE\+ Student ID\),Student Name \(as in UDISE\+\),Date of Birth \(DD\/MM\/YYYY\),Gender,Mobile Number,Mother's Name,Father's Name,Name as per Aadhaar,Aadhaar Number/
    );
    const all = (await request("GET", `${GOV}/apaar?format=csv&sectionId=${world.s1A.id}`, inYear())).buffer.toString();
    assert.match(all, /APAAR id generated/);
  });

  it("is for the school office, not teachers", async () => {
    assert.equal((await request("GET", `${GOV}/readiness`, { as: h.tokens.teacher, ...inYear() })).status, 403);
    assert.equal((await request("GET", `${GOV}/readiness`, { as: h.tokens.office, ...inYear() })).status, 200);
  });
});

/* The Mid Term is published (suite 05): the card and the file take the published report card,
   not live marks; withdrawn, they follow the marks and say PROVISIONAL. Restores it after. */
describe("HPC and UDISE+ results: the published report card, else provisional", () => {
  const RESULT =
    "4.5.1 (a) Result (1-Promoted/Passed, 3-Detained/Not Passed, 4-Promoted without Exam, 5-Dropout, 6-Repeater by Choice)";
  const PERCENT = "4.5.1 (b) % of Overall Marks Obtained";
  const CHECK = "To check before upload (not part of the format)";
  const publication = () => `${A}/exams/${world.exam.id}/result-publication`;

  /* RFC 4180 cells of one line (quoted cells may hold commas) */
  const cells = line => {
    const out = [""];
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted && c === '"' && line[i + 1] === '"') ((out[out.length - 1] += '"'), i++);
      else if (c === '"') quoted = !quoted;
      else if (c === "," && !quoted) out.push("");
      else out[out.length - 1] += c;
    }
    return out;
  };
  const udiseRows = async query => {
    const res = await request("GET", `${GOV}/udise?format=csv&${query}`, inYear());
    assert.equal(res.status, 200, res.buffer.toString().slice(0, 300));
    /* trim() drops the BOM too */
    const [header, ...lines] = res.buffer.toString().trim().split("\r\n").map(cells);
    return lines.map(line => Object.fromEntries(header.map((name, i) => [name, line[i]])));
  };
  /* s1's line (PEN 20240000001, set above) */
  const udiseOfS1 = async () =>
    (await udiseRows(`sectionId=${world.s1A.id}&examId=${world.exam.id}`)).find(
      r => r["Student National Code (PEN)"] === "20240000001"
    );
  const familyCard = async () =>
    (await get(`/api/v1/me/students/${world.s1.id}/report-cards?examId=${world.exam.id}`, { as: h.tokens.student1 }))
      .data.reports[0];
  const liveCard = async () =>
    (await get(`${A}/report-cards/students/${world.s1.id}?examId=${world.exam.id}`)).data.reports[0];
  const setEnglish = marksObtained =>
    post(`${A}/marks`, { studentId: world.s1.id, examPaperId: world.englishPaper.id, marksObtained }, {}, 200);

  it("keeps the published card when a mark is edited after publishing", async () => {
    const marks = (await get(`${A}/marks?studentId=${world.s1.id}&examId=${world.exam.id}`)).data;
    t.english = marks.find(m => m.examPaperId === world.englishPaper.id).marksObtained;
    t.published = await familyCard();
    const before = (await get(card())).data.academic;
    assert.deepEqual(
      [before.resultSource, before.integrity, before.publishedVersion, before.percentage],
      ["PUBLISHED", "VERIFIED", t.published.version, t.published.percentage]
    );

    await setEnglish(t.english - 15);
    const live = await liveCard();
    assert.notEqual(live.percentage, t.published.percentage, "the live result moved");
    assert.equal((await familyCard()).percentage, t.published.percentage, "families still see the published card");

    const after = (await get(card())).data.academic;
    assert.deepEqual(
      [after.resultSource, after.percentage, after.grade, after.result],
      ["PUBLISHED", t.published.percentage, t.published.grade, t.published.result]
    );
    const row = await udiseOfS1();
    assert.equal(row[PERCENT], String(t.published.percentage));
    assert.equal(row[RESULT], t.published.result === "PASS" ? "1" : "3");
    assert.doesNotMatch(row[CHECK], /provisional/i);
    const pdf = await request("GET", `${card()}/pdf`);
    assert.equal(pdf.status, 200);
  });

  it("follows live marks and says PROVISIONAL while not published", async () => {
    await del(publication());
    const live = await liveCard();
    const academic = (await get(card())).data.academic;
    assert.deepEqual(
      [academic.resultSource, academic.publishedVersion, academic.integrity, academic.percentage],
      ["PROVISIONAL", null, null, live.percentage]
    );
    const row = await udiseOfS1();
    assert.equal(row[PERCENT], String(live.percentage));
    assert.match(row[CHECK], /Result provisional: Mid Term is not published/);
    assert.equal((await request("GET", `${card()}/pdf`)).status, 200);
  });

  it("is the published card again once re-published (marks restored)", async () => {
    await setEnglish(t.english);
    const republished = await post(
      publication(),
      { allowIncomplete: true },
      {},
      200
    ); /* two cards still wait for marks */
    const academic = (await get(card())).data.academic;
    assert.deepEqual(
      [academic.resultSource, academic.publishedVersion, academic.percentage],
      ["PUBLISHED", republished.data.publication.version, t.published.percentage]
    );
    assert.equal((await familyCard()).version, republished.data.publication.version);
  });

  it("takes an assessment scheme's published weighted result with schemeId", async () => {
    const both = await request(
      "GET",
      `${GOV}/udise?format=csv&examId=${world.exam.id}&schemeId=${world.exam.id}`,
      inYear()
    );
    assert.equal(both.status, 400);
    const unknown = await request(
      "GET",
      `${GOV}/udise?format=csv&schemeId=7d0e5f3c-3b1a-4c2e-9f4d-2a6b8c1d0e9f`,
      inYear()
    );
    assert.equal(unknown.status, 404);

    /* The annual scheme of suite 15 (published there) */
    const scheme = (await get(`${A}/assessment-schemes`, inYear())).data.find(s => s.name === "Annual");
    assert.ok(scheme, "the annual scheme of suite 15");
    const snapshots = (await get(`${A}/report-cards/snapshots?schemeId=${scheme.id}&limit=100`)).data.filter(
      s => s.publicationStatus === "CURRENT"
    );
    assert.ok(snapshots.length);
    const rows = await udiseRows(`schemeId=${scheme.id}`);
    const byAdmission = new Map(rows.map(r => [r["4.2.1 Admission Number in Present School"], r]));
    const matched = snapshots.filter(s => s.student.admissionNumber && byAdmission.has(s.student.admissionNumber));
    assert.ok(matched.length, "students of the scheme are in the file");
    for (const s of matched) {
      const row = byAdmission.get(s.student.admissionNumber);
      assert.equal(row[PERCENT], s.report.display?.marks ? String(s.report.percentage ?? "") : "");
      assert.equal(row[RESULT], { PASS: "1", FAIL: "3" }[s.report.result] ?? "");
      assert.doesNotMatch(row[CHECK], /provisional/i);
    }
  });
});

describe("data migration 0003: free-text category and religion become codes (AR-W3M-1)", () => {
  it("recodes what the export's patterns match, lists the rest, writes nothing on a dry run, and is idempotent", async () => {
    const { encryptField, decryptField } = await import("../../src/common/crypto/fieldEncryption.js");
    const { recodeStudents } = await import("../../scripts/lib/codedStudentValues.js");
    const { rows: picked } = await h.pool.query(
      "SELECT id, admission_number, category, religion FROM students WHERE tenant_id = $1 ORDER BY id LIMIT 4",
      [h.tenant.id]
    );
    assert.equal(picked.length, 4);
    const legacy = [
      ["obc-a", "Islam"],
      ["General", " hindu "],
      ["Not known", "Hinduism"],
      [null, "Atheist"]
    ];
    const setRaw = (id, category, religion) =>
      h.pool.query("UPDATE students SET category = $2, religion = $3 WHERE id = $1", [id, category, religion]);
    const plain = async () => {
      const { rows } = await h.pool.query(
        "SELECT id, category, religion FROM students WHERE id = ANY($1) ORDER BY id",
        [picked.map(p => p.id)]
      );
      return rows.map(r => [decryptField(r.category), decryptField(r.religion)]);
    };
    const run = options =>
      h.modules.tenancy.runInTenant(h.tenant.id, () => recodeStudents({ batchSize: 2, ...options }));
    try {
      for (const [i, [category, religion]] of legacy.entries())
        await setRaw(picked[i].id, category && encryptField(category), encryptField(religion));
      const unmatched = [
        { admissionNumber: picked[2].admission_number, field: "category", value: "Not known" },
        { admissionNumber: picked[3].admission_number, field: "religion", value: "Atheist" }
      ];
      const byAdmission = list => [...list].sort((a, b) => a.admissionNumber.localeCompare(b.admissionNumber));

      const dry = await run({ dryRun: true });
      assert.deepEqual(dry.recoded, { category: 2, religion: 3 });
      assert.deepEqual(byAdmission(dry.unmatched), byAdmission(unmatched));
      assert.deepEqual(await plain(), legacy, "a dry run writes nothing");

      const done = await run();
      assert.deepEqual(done.recoded, { category: 2, religion: 3 });
      assert.deepEqual(await plain(), [
        ["OBC", "MUSLIM"],
        ["GENERAL", "HINDU"],
        ["Not known", "HINDU"],
        [null, "Atheist"]
      ]);
      const again = await run();
      assert.deepEqual(again.recoded, { category: 0, religion: 0 }, "codes are left alone");
      assert.deepEqual(byAdmission(again.unmatched), byAdmission(unmatched));
    } finally {
      for (const p of picked) await setRaw(p.id, p.category, p.religion);
    }
  });
});
