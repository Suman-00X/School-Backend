import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, get, post, patch, del, uuid } from "../helpers/harness.js";

const A = "/api/v1/academics";

describe("exams and marks", () => {
  it("creates exams and papers with validation", async () => {
    world.exam = (
      await post(`${A}/exams`, {
        examName: "Mid Term",
        examType: "INTERNAL",
        startDate: "2026-09-01",
        endDate: "2026-09-10"
      })
    ).data;
    await post(`${A}/exams`, { examName: "Bad", startDate: "2026-09-10", endDate: "2026-09-01" }, {}, 400);
    world.finalExam = (await post(`${A}/exams/bulk`, { exams: [{ examName: "Final", examType: "FINAL" }] })).data[0];
    assert.equal((await get(`${A}/exams`)).meta.total, 2);

    await post(
      `${A}/exams/${world.exam.id}/papers`,
      { sectionId: world.s1A.id, subjectId: world.math.id, maxMarks: -5 },
      {},
      400
    );
    await post(
      `${A}/exams/${world.exam.id}/papers`,
      { sectionId: world.s1A.id, subjectId: world.math.id, maxMarks: 50, passMarks: 60 },
      {},
      400
    );
    world.paper = (
      await post(`${A}/exams/${world.exam.id}/papers`, {
        sectionId: world.s1A.id,
        subjectId: world.math.id,
        maxMarks: 100,
        passMarks: 35,
        examDate: "2026-09-02"
      })
    ).data;
    assert.equal(world.paper.displayCode, "MA210-A-INTERNAL");
    assert.equal(world.paper.maxMarks, 100);
    world.englishPaper = (
      await post(`${A}/exams/${world.exam.id}/papers`, {
        sectionId: world.s1A.id,
        subjectId: world.english.id,
        maxMarks: 50,
        passMarks: 18
      })
    ).data;
    await post(
      `${A}/exams/${world.exam.id}/papers`,
      { sectionId: world.s1A.id, subjectId: world.math.id, maxMarks: 100 },
      {},
      409
    );
    await get(`${A}/exams/${uuid()}/papers`, {}, 404);
    const papers = await get(`${A}/exams/${world.exam.id}/papers`);
    assert.equal(papers.meta.total, 2);
  });

  it("records marks idempotently with rules enforced", async () => {
    const overMax = await request("POST", `${A}/marks`, {
      body: { studentId: world.s1.id, examPaperId: world.paper.id, marksObtained: 120 }
    });
    assert.equal(overMax.status, 422);
    assert.equal(overMax.body.message, "marksObtained cannot exceed the paper's maximum of 100");
    await post(`${A}/marks`, { studentId: world.s1.id, examPaperId: world.paper.id }, {}, 400);

    assert.equal(
      (await post(`${A}/marks`, { studentId: world.s1.id, examPaperId: world.paper.id, marksObtained: 88 })).message,
      "Marks recorded successfully"
    );
    const updated = await post(
      `${A}/marks`,
      { studentId: world.s1.id, examPaperId: world.paper.id, marksObtained: 89 },
      { as: h.tokens.teacher },
      200
    );
    assert.equal(updated.message, "Marks updated successfully");
    assert.equal(updated.data.evaluatedBy, world.teacher.id);

    await post(
      `${A}/marks`,
      { studentId: world.s1.id, examPaperId: world.paper.id, marksObtained: 1 },
      { as: h.tokens.accountant },
      403
    );
  });

  it("records marks in bulk", async () => {
    const dup = [1, 2].map(() => ({ studentId: world.s1.id, examPaperId: world.paper.id, marksObtained: 50 }));
    await post(`${A}/marks/bulk`, { marks: dup }, {}, 400);
    /* Marks with an absence are refused, not dropped (AUD-137) */
    const both = await post(
      `${A}/marks`,
      { studentId: world.s2.id, examPaperId: world.paper.id, marksObtained: 10, isAbsent: true },
      {},
      422
    );
    assert.match(both.message, /An absent student has no marks or grade/);

    const bulk = await post(
      `${A}/marks/bulk`,
      {
        marks: [
          { studentId: world.s1.id, examPaperId: world.paper.id, marksObtained: 90 },
          { studentId: world.s2.id, examPaperId: world.paper.id, isAbsent: true },
          { studentId: world.s1.id, examPaperId: world.englishPaper.id, marksObtained: 40 },
          { studentId: world.s2.id, examPaperId: world.englishPaper.id, marksObtained: 12 }
        ]
      },
      {},
      200
    );
    assert.deepEqual(bulk.data, { created: 3, updated: 1 });
    assert.equal(bulk.message, "Marks saved: 3 recorded, 1 updated");

    await get(`${A}/marks`, {}, 400);
    const marks = await get(`${A}/marks?studentId=${world.s1.id}&examId=${world.exam.id}`);
    assert.equal(marks.meta.total, 2);
    const math = marks.data.find(m => m.examPaperId === world.paper.id);
    assert.equal(math.marksObtained, 90);
    assert.equal(math.examPaper.exam.examName, "Mid Term");
  });

  it("reads marks per paper and per section", async () => {
    const paper = await get(`${A}/marks?examPaperId=${world.paper.id}`, { as: h.tokens.teacher });
    assert.equal(paper.meta.total, 2);
    const absent = paper.data.find(m => m.studentId === world.s2.id);
    assert.equal(absent.isAbsent, true);
    assert.ok(absent.student.user.firstName, "with the student's name");

    assert.equal((await get(`${A}/marks?sectionId=${world.s1A.id}&examId=${world.exam.id}`)).meta.total, 4);
    assert.equal((await get(`${A}/marks?sectionId=${world.s1A.id}&studentId=${world.s2.id}`)).meta.total, 2);
    assert.equal((await get(`${A}/marks?sectionId=${world.s2A.id}`)).meta.total, 0);
    await get(`${A}/marks?examPaperId=${uuid()}`, {}, 404);
    await get(`${A}/marks?sectionId=${world.s2A.id}`, { as: h.tokens.teacher }, 403);
  });

  it("checks every entry of a bulk save, and saves none when any is refused", async () => {
    const refused = await request("POST", `${A}/marks/bulk`, {
      body: {
        marks: [
          { studentId: world.s1.id, examPaperId: world.paper.id, marksObtained: 91 },
          { studentId: world.s1.id, examPaperId: world.englishPaper.id, marksObtained: 60 },
          { studentId: world.s3.id, examPaperId: world.paper.id, marksObtained: 10 }
        ]
      }
    });
    assert.equal(refused.status, 422);
    assert.equal(
      refused.body.message,
      "2 of 3 entries cannot be saved, so none were: marks[1]: marksObtained cannot exceed the paper's maximum of 50; marks[2]: The student is not enrolled in this paper's section"
    );
    assert.deepEqual(
      refused.body.error.details.map(d => d.field),
      ["marks.1", "marks.2"]
    );
    const [math] = (await get(`${A}/marks?studentId=${world.s1.id}&examPaperId=${world.paper.id}`)).data;
    assert.equal(math.marksObtained, 90, "the good entry was not saved either");

    /* Every entry refused for the same reason keeps that status */
    const outside = await request("POST", `${A}/marks/bulk`, {
      as: h.tokens.teacher2,
      body: { marks: [{ studentId: world.s1.id, examPaperId: world.paper.id, marksObtained: 70 }] }
    });
    assert.equal(outside.status, 403);
  });

  it("clears a marks entry for whoever may record it", async () => {
    const [entry] = (await get(`${A}/marks?studentId=${world.s2.id}&examPaperId=${world.englishPaper.id}`)).data;
    const [math] = (await get(`${A}/marks?studentId=${world.s1.id}&examPaperId=${world.paper.id}`)).data;
    await del(`${A}/marks/${entry.id}`, { as: h.tokens.accountant }, 403);
    /* teacher2 teaches English in 1-A, not Mathematics */
    await del(`${A}/marks/${math.id}`, { as: h.tokens.teacher2 }, 403);
    const cleared = await del(`${A}/marks/${entry.id}`);
    assert.equal(cleared.message, "Marks cleared successfully");
    assert.equal(cleared.data.marksObtained, 12);
    assert.equal((await get(`${A}/marks?examPaperId=${world.englishPaper.id}`)).meta.total, 1);
    await del(`${A}/marks/${entry.id}`, {}, 404);

    /* Recording it again brings the entry back */
    await post(
      `${A}/marks`,
      { studentId: world.s2.id, examPaperId: world.englishPaper.id, marksObtained: 12 },
      {},
      200
    );
    assert.equal((await get(`${A}/marks?examPaperId=${world.englishPaper.id}`)).meta.total, 2);
  });

  it("clears an exam's type and dates, and a paper's date, times and room, with null", async () => {
    const exam = (
      await post(`${A}/exams`, {
        examName: "Clearable",
        examType: "INTERNAL",
        startDate: "2026-09-01",
        endDate: "2026-09-04"
      })
    ).data;
    const cleared = await patch(`${A}/exams/${exam.id}`, { examType: null, startDate: null, endDate: null });
    assert.deepEqual([cleared.data.examType, cleared.data.startDate, cleared.data.endDate], [null, null, null]);

    const paper = (
      await post(`${A}/exams/${exam.id}/papers`, {
        sectionId: world.s1A.id,
        subjectId: world.math.id,
        maxMarks: 20,
        examDate: "2026-09-03",
        startTime: "09:00",
        endTime: "10:00",
        room: "Hall"
      })
    ).data;
    const unscheduled = await patch(`${A}/exams/${exam.id}/papers/${paper.id}`, {
      examDate: null,
      startTime: null,
      endTime: null,
      room: null
    });
    assert.deepEqual(
      [unscheduled.data.examDate, unscheduled.data.startTime, unscheduled.data.endTime, unscheduled.data.room],
      [null, null, null, null]
    );
    /* One time can be cleared while the other stays */
    await patch(`${A}/exams/${exam.id}/papers/${paper.id}`, { startTime: "09:00", endTime: "10:00" });
    const half = await patch(`${A}/exams/${exam.id}/papers/${paper.id}`, { startTime: null });
    assert.deepEqual([half.data.startTime, half.data.endTime], [null, "10:00:00"]);
    await del(`${A}/exams/${exam.id}`);
  });

  it("removes an exam nothing depends on, with its papers", async () => {
    const spare = (await post(`${A}/exams`, { examName: "Spare Test" })).data;
    await post(`${A}/exams/${spare.id}/papers`, { sectionId: world.s1A.id, subjectId: world.math.id, maxMarks: 20 });
    await del(`${A}/exams/${spare.id}`);
    await get(`${A}/exams/${spare.id}`, {}, 404);
    await get(`${A}/exams/${spare.id}/papers`, {}, 404);
    await del(`${A}/exams/${spare.id}`, {}, 404);

    /* The name is free again */
    const again = (await post(`${A}/exams`, { examName: "Spare Test" })).data;
    await del(`${A}/exams/${again.id}`);

    /* Mid Term has recorded marks */
    const refused = await del(`${A}/exams/${world.exam.id}`, {}, 409);
    assert.match(refused.message, /recorded marks/);
    await del(`${A}/exams/${world.exam.id}`, { as: h.tokens.teacher }, 403);
  });
});
