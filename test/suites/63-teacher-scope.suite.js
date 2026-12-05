import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { request } from "../helpers/harness.js";
import { seededSchool } from "../helpers/seeded-school.js";

/* AUD-025: a teacher writes marks, attendance, diary lines and homework only where they teach
   (D-11, AUD-070), on the seeded school's real timetable. The teacher is a subject teacher of
   section X (not its class teacher) and teaches nothing in section Y. Every refused write
   leaves the records as they were. */

const A = "/api/v1/academics";
const t = {};
const show = res => `${res.status} ${JSON.stringify(res.body).slice(0, 300)}`;
const refused = (res, what) => assert.equal(res.status, 403, `${what}: ${show(res)}`);

/* The records a refused write could have changed */
const state = async () => {
  const { api } = t.school;
  const marks = async (sectionId, paperId) =>
    (await api("GET", `/academics/marks?sectionId=${sectionId}&examId=${t.examId}&limit=100`)).data
      .filter(m => m.examPaperId === paperId)
      .map(m => [m.id, m.marksObtained, m.isAbsent]);
  const register = async sectionId =>
    (await api("GET", `/academics/attendance/register?sectionId=${sectionId}&date=${t.day}`)).data;
  const diary = async sectionId => (await api("GET", `/academics/diary/sections/${sectionId}/day?date=${t.day}`)).data;
  return {
    otherSubjectMarks: await marks(t.x.id, t.x.otherPaper.examPaperId),
    otherSectionMarks: await marks(t.y.id, t.y.paper.examPaperId),
    registerX: await register(t.x.id),
    registerY: await register(t.y.id),
    diaryX: await diary(t.x.id),
    diaryY: await diary(t.y.id),
    homework: (await api("GET", "/academics/homework?limit=1")).meta.total
  };
};

describe("teacher scope: writes only where the teacher teaches (AUD-025)", () => {
  before(async () => {
    const school = await seededSchool();
    t.school = school;
    const { api } = school;
    const sections = (await api("GET", "/academics/sections?limit=100")).data;
    const assignments = (await api("GET", "/academics/teacher-assignments?limit=100")).data;

    /* A teacher who teaches one subject in X without being its class teacher or deputy, and nothing in Y */
    for (const teacher of school.accounts.filter(a => a.role === "TEACHER")) {
      const mine = assignments.filter(a => a.teacherId === teacher.profileId);
      const leads = s => s.classTeacherId === teacher.profileId || s.deputyClassTeacherId === teacher.profileId;
      const x = sections.find(s => !leads(s) && mine.some(a => a.sectionId === s.id));
      const y = sections.find(s => !leads(s) && !mine.some(a => a.sectionId === s.id));
      if (x && y) {
        t.teacher = teacher;
        t.x = { ...x, subjectId: mine.find(a => a.sectionId === x.id).subjectId };
        t.y = y;
        break;
      }
    }
    assert.ok(t.teacher, "the seeded school has such a teacher");

    /* An exam with marks in both sections: own paper, another subject's paper in X, a paper in Y */
    const exam = (await api("GET", "/academics/exams?limit=100")).data[0];
    t.examId = exam.id;
    const marksIn = async sectionId =>
      (await api("GET", `/academics/marks?sectionId=${sectionId}&examId=${exam.id}&limit=100`)).data;
    const xMarks = await marksIn(t.x.id);
    t.x.ownMark = xMarks.find(m => m.examPaper.subject.id === t.x.subjectId && m.marksObtained !== null);
    t.x.otherPaper = xMarks.find(m => m.examPaper.subject.id !== t.x.subjectId);
    t.y.paper = (await marksIn(t.y.id))[0];
    assert.ok(t.x.ownMark && t.x.otherPaper && t.y.paper, "marks in both sections");

    /* A school day of the year so far */
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    const from = new Date(Date.parse(today) - 21 * 86_400_000).toISOString().slice(0, 10);
    t.day = (await api("GET", `/academics/calendar/working-days?from=${from}&to=${today}`)).data.workingDays.at(-1);
    t.before = await state();
  });

  const post = (url, body) => request("POST", `${A}${url}`, { as: t.teacher.token, body });

  it("marks: refused for another subject's paper in X and for a paper of Y; own paper allowed", async () => {
    const mark = m => ({ studentId: m.studentId, examPaperId: m.examPaperId, marksObtained: 1 });
    refused(await post("/marks", mark(t.x.otherPaper)), "another subject in X");
    refused(await post("/marks", mark(t.y.paper)), "a section the teacher does not teach");
    refused(await post("/marks/bulk", { marks: [mark(t.y.paper)] }), "bulk, section Y");
    refused(await post("/marks/bulk", { marks: [mark(t.x.otherPaper)] }), "bulk, another subject");
    const removal = await request("DELETE", `${A}/marks/${t.y.paper.id}`, { as: t.teacher.token });
    assert.ok([403, 404].includes(removal.status), `delete a mark of Y: ${show(removal)}`);

    /* Positive control: the same marks again on the teacher's own paper */
    const own = t.x.ownMark;
    const res = await post("/marks", {
      studentId: own.studentId,
      examPaperId: own.examPaperId,
      marksObtained: Number(own.marksObtained)
    });
    assert.ok(res.status === 200 || res.status === 201, `own paper: ${show(res)}`);
  });

  it("attendance: refused for X (a subject teacher, not the class teacher) and for Y", async () => {
    for (const section of [t.x, t.y]) {
      const student = section === t.x ? t.x.ownMark.studentId : t.y.paper.studentId;
      const res = await post("/attendance", {
        sectionId: section.id,
        date: t.day,
        records: [{ studentId: student, status: "ABSENT", remarks: "Marked by someone else" }]
      });
      refused(res, `day register of ${section.id === t.x.id ? "X" : "Y"}`);
    }
  });

  it("diary: refused for Y and for another subject in X; own subject in X allowed", async () => {
    const line = (sectionId, subjectId) => ({
      sectionId,
      entryDate: t.day,
      kind: "CLASSWORK",
      subjectId,
      body: "Chapter 5"
    });
    refused(await post("/diary/entries", line(t.y.id, t.x.subjectId)), "diary in Y");
    refused(await post("/diary/entries", line(t.x.id, t.x.otherPaper.examPaper.subject.id)), "another subject in X");
    refused(
      await post("/diary/entries", { sectionId: t.x.id, entryDate: t.day, kind: "REMINDER", body: "Bring crayons" }),
      "a section-wide reminder in X (class teacher's)"
    );

    const own = await post("/diary/entries", line(t.x.id, t.x.subjectId));
    assert.equal(own.status, 201, `own subject: ${show(own)}`);
    const removed = await request("DELETE", `${A}/diary/entries/${own.body.data.id}`, { as: t.teacher.token });
    assert.ok(removed.status < 300, show(removed));
  });

  it("homework: refused for Y and for another subject in X", async () => {
    const homework = (sectionId, subjectId) => ({ sectionId, subjectId, title: "Not mine", dueDate: t.day });
    refused(await post("/homework", homework(t.y.id, t.x.subjectId)), "homework in Y");
    refused(await post("/homework", homework(t.x.id, t.x.otherPaper.examPaper.subject.id)), "another subject in X");
  });

  it("left the marks, registers, diaries and homework as they were", async () => {
    assert.deepEqual(await state(), t.before);
  });
});
