import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, get, patch, post, request, settleJobs } from "../helpers/harness.js";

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
});
