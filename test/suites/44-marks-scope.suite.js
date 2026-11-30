import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, get } from "../helpers/harness.js";

/* AUD-070: a subject teacher reads the marks of the subjects they teach; the class teacher
   reads the whole section (as report cards, D-11). Section 1-A: teacher is class teacher
   and teaches Mathematics, teacher2 teaches English only. */

const A = "/api/v1/academics";
const as = token => ({ as: token });
const subjectsOf = rows => [...new Set(rows.map(m => m.examPaper.subject.subjectName))].sort();

describe("marks: a subject teacher sees their subjects only", () => {
  it("a section's marks: every subject for the class teacher, English only for the English teacher", async () => {
    const url = `${A}/marks?sectionId=${world.s1A.id}&examId=${world.exam.id}&limit=100`;
    const all = await get(url);
    assert.ok(subjectsOf(all.data).length > 1, "the section has marks in several subjects");

    const classTeacher = await get(url, as(h.tokens.teacher));
    assert.equal(classTeacher.meta.total, all.meta.total);

    const english = await get(url, as(h.tokens.teacher2));
    assert.ok(english.meta.total > 0);
    assert.deepEqual(subjectsOf(english.data), ["English"]);
  });

  it("a student's marks and a paper of another subject", async () => {
    const student = await get(`${A}/marks?studentId=${world.s1.id}&limit=100`, as(h.tokens.teacher2));
    assert.deepEqual(subjectsOf(student.data), ["English"]);

    /* A Mathematics paper of the section, from the marks the class teacher sees */
    const section = await get(`${A}/marks?sectionId=${world.s1A.id}&limit=100`, as(h.tokens.teacher));
    const paperId = section.data.find(m => m.examPaper.subject.subjectName === "Mathematics").examPaperId;
    const maths = await request("GET", `${A}/marks?examPaperId=${paperId}`, as(h.tokens.teacher2));
    assert.equal(maths.status, 403);
    assert.equal(maths.body.message, "You can only do this for subjects you teach in this section");
    assert.equal((await request("GET", `${A}/marks?examPaperId=${paperId}`, as(h.tokens.teacher))).status, 200);
  });
});
