import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, get, patch, post, request, settleJobs } from "../helpers/harness.js";
import { compact, pdfCompactText } from "../helpers/pdf.js";

/* Admit cards (academics/admit-cards) follow the exam's papers after they are issued.
   Uses the Mid Term and its Class 1-A paper; removes the cards it issues. */

const A = "/api/v1/academics";
const inYear = () => ({ headers: { "x-academic-year-id": world.exam.academicYearId } });

const papersUrl = () => `${A}/exams/${world.exam.id}/papers`;
const t = {};

/* The paper's line on the student's card (codes may have been renamed since: read it now) */
const paperLine = async studentId => {
  const card = (await get(`${A}/exams/${world.exam.id}/admit-cards`, inYear())).data.find(
    c => c.studentId === studentId
  );
  return card?.papers.find(p => p.displayCode === t.paper.displayCode);
};

describe("admit cards", () => {
  it("keeps issued cards' papers in step with the exam's schedule", async () => {
    /* (world.paper is the inventory's A4 paper by now) */
    [t.paper] = (await get(`${papersUrl()}?sectionId=${world.s1A.id}`, inYear())).data;
    const generated = await post(`${A}/exams/${world.exam.id}/admit-cards`, {}, inYear(), 200);
    assert.ok(generated.data.issued > 0);
    const before = await paperLine(world.s1.id);
    assert.ok(before, "the card lists the paper");

    /* Another room: the card shows it once the change has been handled */
    const original = t.paper;
    await patch(`${papersUrl()}/${t.paper.id}`, { room: "Hall 7" });
    await settleJobs();
    assert.equal((await paperLine(world.s1.id)).room, "Hall 7");
    assert.equal((await paperLine(world.s1.id)).startTime, before.startTime, "the rest is unchanged");

    if (original.room) await patch(`${papersUrl()}/${t.paper.id}`, { room: original.room });
    await settleJobs();
  });

  it("tells marks entry and the class sheet who holds a card (U26)", async () => {
    const holders = await get(`${A}/exams/${world.exam.id}/admit-cards/holders?sectionId=${world.s1A.id}`, inYear());
    assert.equal(holders.data.cardsIssued, true);
    assert.deepEqual(
      holders.data.students.find(s => s.studentId === world.s1.id),
      { studentId: world.s1.id, status: "ISSUED", withdrawnReason: null }
    );
    assert.match(holders.message, /^\d+ students? of the section hold an admit card$/);
    await get(`${A}/exams/${world.exam.id}/admit-cards/holders`, inYear(), 400);
  });

  it("refuses a new timetable once cards carry the papers' dates (U25)", async () => {
    const refused = await request("POST", `${A}/scheduling/exam-timetable/runs`, { body: { examId: world.exam.id } });
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /^Admit cards for .+ are issued with the papers' dates on them/);
    await h.pool.query("DELETE FROM admit_cards WHERE tenant_id = $1", [h.tenant.id]);
  });

  it("withholds a card from a student below the attendance rule, unless exempted (D-79, AUD-093)", async () => {
    const exam = world.exam.id;
    const E = `${A}/exam-eligibility/policy`;
    t.policy = (await get(E)).data;
    /* s1 absent on a school day of the term before the exam, in a register no other test
       took (removed again below) */
    const taken = new Set(
      (await h.pool.query("SELECT date::text FROM attendance_sessions WHERE section_id = $1", [world.s1A.id])).rows.map(
        r => r.date
      )
    );
    const day = ["2026-08-25", "2026-08-26", "2026-08-27", "2026-08-18", "2026-08-19"].find(d => !taken.has(d));
    const [session] = (
      await h.pool.query(
        `INSERT INTO attendance_sessions (tenant_id, academic_year_id, section_id, date, kind, taken_by)
         VALUES ($1, $2, $3, $4, 'DAY', $5) RETURNING id`,
        [h.tenant.id, world.exam.academicYearId, world.s1A.id, day, h.admin.id]
      )
    ).rows;
    t.absentSession = session.id;
    await h.pool.query(
      `INSERT INTO attendance_records
         (tenant_id, session_id, academic_year_id, section_id, student_id, date, kind, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'DAY', 'ABSENT')`,
      [h.tenant.id, session.id, world.exam.academicYearId, world.s1A.id, world.s1.id, day]
    );

    await patch(E, { attendanceRuleEnabled: true, minAttendancePercentage: 100 });
    const verdict = await get(`${A}/exams/${exam}/eligibility?sectionId=${world.s1A.id}`, inYear());
    const s1 = verdict.data.sections[0].students.find(s => s.studentId === world.s1.id);
    assert.equal(s1.eligible, false);
    assert.equal(s1.attendance.met, false);
    assert.match(s1.reasons[0], /^Attendance [\d.]+% is below the required 100%$/);
    /* The same figure as the student's attendance over the same range (D-30: marked days only) */
    const own = await get(`${A}/attendance/students/${world.s1.id}?to=${verdict.data.attendanceThrough}`, inYear());
    assert.equal(s1.attendance.percentage, own.data.percentage, "eligibility matches the attendance summary");

    /* Generating issues no card to s1; the family sees none */
    const generated = await post(`${A}/exams/${exam}/admit-cards`, { sectionId: world.s1A.id }, inYear(), 200);
    assert.ok(generated.data.notEligible >= 1, JSON.stringify(generated.data));
    assert.match(generated.message, /not eligible/);
    const holders = async () =>
      (await get(`${A}/exams/${exam}/admit-cards/holders?sectionId=${world.s1A.id}`, inYear())).data.students.find(
        s => s.studentId === world.s1.id
      );
    assert.notEqual((await holders())?.status, "ISSUED");
    const family = await get(`/api/v1/me/students/${world.s1.id}/admit-cards`, { as: h.tokens.student1 });
    assert.ok(!family.data.some(card => card.examId === exam), "no card in the portal");

    /* An exemption lets them sit it: the next generation issues the card */
    await post(
      `${A}/exams/${exam}/eligibility-exemptions`,
      { studentId: world.s1.id, reason: "Medical leave" },
      inYear()
    );
    const exempted = (
      await get(`${A}/exams/${exam}/eligibility?sectionId=${world.s1A.id}`, inYear())
    ).data.sections[0].students.find(s => s.studentId === world.s1.id);
    assert.deepEqual(
      [exempted.eligible, exempted.meetsRules, exempted.exemption.reason],
      [true, false, "Medical leave"]
    );
    await post(`${A}/exams/${exam}/admit-cards`, { sectionId: world.s1A.id }, inYear(), 200);
    assert.equal((await holders()).status, "ISSUED");

    /* The issued card prints for the office and for the family, with the student on it */
    const card = (await get(`${A}/exams/${exam}/admit-cards`, inYear())).data.find(c => c.studentId === world.s1.id);
    for (const [url, as] of [
      [`${A}/exams/${exam}/admit-cards/${card.id}/pdf`, h.tokens.admin],
      [`/api/v1/me/students/${world.s1.id}/admit-cards/${card.id}/pdf`, h.tokens.student1]
    ]) {
      const pdf = await request("GET", url, { as, ...inYear() });
      assert.equal(pdf.status, 200, url);
      assert.equal(pdf.headers.get("content-type"), "application/pdf");
      const text = pdfCompactText(pdf.buffer);
      assert.ok(text.includes(compact("Fstudent1 Lstudent1")) && text.includes(compact(world.exam.examName)), text);
    }

    /* Exemption removed: the card is withdrawn at the next generation */
    await request("DELETE", `${A}/exams/${exam}/eligibility-exemptions/${world.s1.id}`, inYear());
    const again = await post(`${A}/exams/${exam}/admit-cards`, { sectionId: world.s1A.id }, inYear(), 200);
    assert.ok(again.data.withdrawn >= 1, JSON.stringify(again.data));
    const withdrawn = await holders();
    assert.notEqual(withdrawn.status, "ISSUED");
  });

  it("puts the eligibility policy and attendance back", async () => {
    const { attendanceRuleEnabled, minAttendancePercentage, duesRuleEnabled, maxOverdueAmount } = t.policy;
    await patch(`${A}/exam-eligibility/policy`, {
      attendanceRuleEnabled,
      minAttendancePercentage,
      duesRuleEnabled,
      maxOverdueAmount
    });
    await h.pool.query("DELETE FROM attendance_records WHERE session_id = $1", [t.absentSession]);
    await h.pool.query("DELETE FROM attendance_sessions WHERE id = $1", [t.absentSession]);
    await h.pool.query("DELETE FROM admit_cards WHERE tenant_id = $1", [h.tenant.id]);
  });
});
