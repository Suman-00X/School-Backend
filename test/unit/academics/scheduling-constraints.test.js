/* The timetable solvers on tiny, hand-checkable inputs (scheduling-solvers.test.js covers
   whole schools): a teacher or room never in two places, breaks never used and never inside
   a double, subject and teacher daily limits, periods in a row, fixed and blocked cells, and
   each impossible demand reported with its numbers; for exams, papers a day, free days
   between papers, other exams, sittings too short, and papers sat together.

     node --test test/unit/academics/scheduling-constraints.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { solveClassTimetable } from "../../../src/modules/academics/scheduling/solvers/classTimetable.solver.js";
import { solveExamTimetable } from "../../../src/modules/academics/scheduling/solvers/examTimetable.solver.js";

/* ---------- class timetables ---------- */

/* A bell: "P" a teaching period, "B" a break -> [{ id, periodNumber, name, isBreak }] */
const bell = pattern =>
  [...pattern].map((kind, i) => ({
    id: `p${i + 1}`,
    periodNumber: i + 1,
    name: kind === "B" ? "Break" : `P${i + 1}`,
    isBreak: kind === "B"
  }));
const lesson = (sectionId, subjectId, teacherId, perWeek, extra = {}) => ({
  sectionId,
  subjectId,
  teacherId,
  perWeek,
  doubles: 0,
  ...extra
});
const solve = input => solveClassTimetable({ fixed: [], blocked: [], seed: 1, attempts: 2, ...input });
const cells = (placements, key) => placements.map(p => `${p[key]}|${p.weekday}|${p.periodId}`);
const assertNoClash = (placements, key) => {
  const list = cells(placements, key);
  assert.equal(new Set(list).size, list.length, `no ${key} in two places at once`);
};
const issue = (result, code) => result.issues.find(i => i.code === code);

describe("class solver: one place at a time", () => {
  it("never double-books a teacher shared by two sections", () => {
    const result = solve({
      days: [1, 2],
      periods: bell("PPP"),
      lessons: [lesson("6A", "MATH", "T1", 3), lesson("6B", "MATH", "T1", 3)]
    });
    assert.equal(result.score.complete, true);
    assertNoClash(result.placements, "teacherId");
    assertNoClash(result.placements, "sectionId");
  });

  it("never puts two classes in one room at once", () => {
    const result = solve({
      days: [1],
      periods: bell("PP"),
      lessons: [lesson("9A", "SCI", "T1", 1, { room: "LAB" }), lesson("9B", "SCI", "T2", 1, { room: "LAB" })]
    });
    assert.equal(result.score.complete, true);
    assertNoClash(result.placements, "room");
    assert.ok(result.placements.every(p => p.room === "LAB"));
  });

  it("reports a teacher with more classes than cells, and places what fits", () => {
    const result = solve({
      days: [1],
      periods: bell("PPP"),
      lessons: [lesson("6A", "MATH", "T1", 3), lesson("6B", "MATH", "T1", 3)]
    });
    assert.deepEqual(issue(result, "TEACHER_OVERLOADED"), {
      severity: "ERROR",
      code: "TEACHER_OVERLOADED",
      teacherId: "T1",
      needed: 6,
      available: 3,
      taughtOutsideScope: 0
    });
    assert.deepEqual([result.score.placedPeriods, result.score.requiredPeriods, result.score.complete], [3, 6, false]);
    assertNoClash(result.placements, "teacherId");
    assert.equal(
      result.unplaced.reduce((n, u) => n + u.missingPeriods, 0),
      3
    );
  });

  it("reports a room needed more often than the week has cells", () => {
    const result = solve({
      days: [1],
      periods: bell("PP"),
      lessons: [lesson("9A", "SCI", "T1", 2, { room: "LAB" }), lesson("9B", "SCI", "T2", 1, { room: "LAB" })]
    });
    assert.deepEqual([issue(result, "ROOM_OVERLOADED").needed, issue(result, "ROOM_OVERLOADED").available], [3, 2]);
    assertNoClash(result.placements, "room");
  });
});

describe("class solver: breaks and doubles", () => {
  it("never places a class in a break", () => {
    const result = solve({ days: [1, 2, 3], periods: bell("PPBPP"), lessons: [lesson("7A", "ENG", "T1", 12)] });
    assert.equal(result.score.complete, true);
    assert.ok(!result.placements.some(p => p.periodId === "p3"));
    assert.deepEqual(result.stats.grid, { days: 3, teachingPeriods: 4, cells: 12, sections: 1, teachers: 1 });
  });

  it("puts a double in two joined periods, never across the break", () => {
    for (const seed of [1, 2, 3]) {
      const result = solve({
        days: [1],
        periods: bell("PBPP"),
        lessons: [lesson("8A", "SCI", "T1", 2, { doubles: 1 })],
        seed
      });
      assert.deepEqual(
        result.placements.map(p => [p.periodId, p.double]),
        [
          ["p3", true],
          ["p4", true]
        ]
      );
    }
  });

  it("reports doubles when no two periods are joined", () => {
    const result = solve({
      days: [1, 2],
      periods: bell("PBPBP"),
      lessons: [lesson("8A", "SCI", "T1", 2, { doubles: 1 })]
    });
    assert.deepEqual(issue(result, "NO_DOUBLE_PERIODS"), {
      severity: "ERROR",
      code: "NO_DOUBLE_PERIODS",
      needed: 1,
      available: 0
    });
    assert.deepEqual(
      [result.unplaced[0].missingDoubles, result.unplaced[0].missingPeriods, result.unplaced[0].reasons],
      [1, 2, { NO_ROOM_FOR_DOUBLE: 6 }]
    );
  });

  it("does not ask for more doubles than half the periods", () => {
    const result = solve({
      days: [1, 2],
      periods: bell("PPPP"),
      lessons: [lesson("8A", "SCI", "T1", 3, { doubles: 5 })]
    });
    assert.equal(result.score.complete, true);
    assert.equal(result.placements.filter(p => p.double).length, 2);
  });
});

describe("class solver: daily limits and periods in a row", () => {
  it("keeps a subject to maxPerDay periods a day", () => {
    const result = solve({
      days: [1, 2, 3],
      periods: bell("PPPP"),
      lessons: [lesson("6A", "HIN", "T1", 3, { maxPerDay: 1 })]
    });
    assert.equal(result.score.complete, true);
    assert.deepEqual(result.placements.map(p => p.weekday).sort(), [1, 2, 3]);
  });

  it("reports a subject needing more than days x maxPerDay", () => {
    const result = solve({
      days: [1, 2, 3],
      periods: bell("PPPP"),
      lessons: [lesson("6A", "HIN", "T1", 4, { maxPerDay: 1 })]
    });
    const limit = issue(result, "SUBJECT_DAILY_LIMIT_TOO_LOW");
    assert.deepEqual([limit.sectionId, limit.subjectId, limit.needed, limit.available], ["6A", "HIN", 4, 3]);
    assert.equal(result.placements.length, 3);
    assert.ok(result.unplaced[0].reasons.SUBJECT_DAILY_LIMIT > 0);
  });

  it("keeps a teacher to their own daily limit", () => {
    const result = solve({
      days: [1, 2],
      periods: bell("PPPP"),
      lessons: [lesson("6A", "MATH", "T1", 2), lesson("6B", "MATH", "T1", 2)],
      teacherLimits: { T1: { maxPerDay: 2 } }
    });
    assert.equal(result.score.complete, true);
    for (const day of [1, 2]) assert.equal(result.placements.filter(p => p.weekday === day).length, 2);
  });

  it("reports a teacher whose week fits only above the daily limit", () => {
    const result = solve({
      days: [1, 2],
      periods: bell("PPPP"),
      lessons: [lesson("6A", "MATH", "T1", 3), lesson("6B", "MATH", "T1", 3)],
      defaults: { teacherMaxPerDay: 2 }
    });
    assert.deepEqual(
      [issue(result, "TEACHER_DAILY_LIMIT_TOO_LOW").needed, issue(result, "TEACHER_DAILY_LIMIT_TOO_LOW").available],
      [6, 4]
    );
    assert.equal(result.placements.length, 4);
  });

  it("never gives a teacher more periods in a row than allowed; a break ends the run", () => {
    /* PP B PP with at most 2 in a row: all four periods of the day can be taught */
    const result = solve({
      days: [1],
      periods: bell("PPBPP"),
      lessons: [lesson("6A", "MATH", "T1", 2), lesson("6B", "MATH", "T1", 2)],
      teacherLimits: { T1: { maxConsecutive: 2 } }
    });
    assert.equal(result.score.complete, true);

    /* PPP with at most 1 in a row: only the 1st and 3rd periods */
    const tight = solve({
      days: [1],
      periods: bell("PPP"),
      lessons: [lesson("6A", "MATH", "T1", 2), lesson("6B", "MATH", "T1", 1)],
      teacherLimits: { T1: { maxConsecutive: 1 } }
    });
    assert.deepEqual(tight.placements.map(p => p.periodId).sort(), ["p1", "p3"]);
    assert.deepEqual(tight.unplaced[0].reasons.TEACHER_CONSECUTIVE_LIMIT > 0, true);
  });
});

describe("class solver: fixed and blocked cells", () => {
  it("builds around a fixed class without moving or repeating it", () => {
    const fixed = [{ sectionId: "6A", subjectId: "ENG", teacherId: "T1", weekday: 1, periodId: "p1" }];
    const result = solve({
      days: [1],
      periods: bell("PPP"),
      lessons: [lesson("6A", "MATH", "T2", 2), lesson("6B", "ENG", "T1", 2)],
      fixed
    });
    assert.equal(result.score.complete, true);
    assert.ok(
      !result.placements.some(
        p => p.weekday === 1 && p.periodId === "p1" && (p.sectionId === "6A" || p.teacherId === "T1")
      )
    );
    assertNoClash([...fixed, ...result.placements], "teacherId");
    assertNoClash([...fixed, ...result.placements], "sectionId");
  });

  it("leaves a teacher's unavailable cells empty, and explains a class that cannot go anywhere", () => {
    const blocked = ["p1", "p2"].map(periodId => ({
      kind: "TEACHER",
      id: "T1",
      weekday: 1,
      periodId,
      reason: "UNAVAILABLE"
    }));
    const result = solve({ days: [1], periods: bell("PP"), lessons: [lesson("6A", "MATH", "T1", 1)], blocked });
    assert.deepEqual([issue(result, "TEACHER_OVERLOADED").available, result.placements.length], [0, 0]);
    assert.deepEqual(result.unplaced, [
      {
        sectionId: "6A",
        subjectId: "MATH",
        teacherId: "T1",
        missingPeriods: 1,
        missingDoubles: 0,
        reasons: { TEACHER_UNAVAILABLE: 2 }
      }
    ]);
  });

  it("counts lessons taught outside the scope toward the teacher's day", () => {
    const blocked = [{ kind: "TEACHER", id: "T1", weekday: 1, periodId: "p1", reason: "LESSON" }];
    const result = solve({
      days: [1, 2],
      periods: bell("PPP"),
      lessons: [lesson("6A", "MATH", "T1", 3)],
      blocked,
      teacherLimits: { T1: { maxPerDay: 2 } }
    });
    assert.equal(result.score.complete, true);
    assert.equal(result.placements.filter(p => p.weekday === 1).length, 1);
    assert.ok(!result.placements.some(p => p.weekday === 1 && p.periodId === "p1"));
  });

  it("keeps a section's closed cells empty, and reports a section that cannot fit its week", () => {
    const blocked = ["p2", "p3"].map(periodId => ({
      kind: "SECTION",
      id: "6A",
      weekday: 1,
      periodId,
      reason: "CLOSED"
    }));
    const result = solve({ days: [1], periods: bell("PPP"), lessons: [lesson("6A", "MATH", "T1", 2)], blocked });
    assert.deepEqual(
      result.placements.map(p => p.periodId),
      ["p1"]
    );
    assert.deepEqual(
      [issue(result, "SECTION_OVERLOADED").needed, issue(result, "SECTION_OVERLOADED").available],
      [2, 1]
    );
    assert.deepEqual(result.unplaced[0].reasons, { SECTION_FULL: 1, SECTION_CLOSED: 2 });
  });

  it("keeps a room's blocked cells empty", () => {
    const blocked = [{ kind: "ROOM", id: "LAB", weekday: 1, periodId: "p1", reason: "LESSON" }];
    const result = solve({
      days: [1],
      periods: bell("PP"),
      lessons: [lesson("9A", "SCI", "T1", 1, { room: "LAB" })],
      blocked
    });
    assert.deepEqual(
      result.placements.map(p => p.periodId),
      ["p2"]
    );
  });
});

/* ---------- exam timetables ---------- */

const DATES = ["2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04"];
const MORNING = [{ name: "Morning", startTime: "09:30", endTime: "12:30" }];
const BOTH = [...MORNING, { name: "Afternoon", startTime: "13:30", endTime: "16:30" }];
const examPaper = (id, sectionId, subjectId, extra = {}) => ({
  id,
  sectionId,
  classId: "C10",
  subjectId,
  component: null,
  ...extra
});
const exams = input => solveExamTimetable({ seed: 1, attempts: 2, sessions: MORNING, ...input });
const dateOf = (result, paperId) => result.rows.find(r => r.paperId === paperId)?.examDate;

describe("exam solver", () => {
  it("gives a section at most one paper a day by default", () => {
    const papers = ["ENG", "MATH", "SCI"].map(s => examPaper(`10A-${s}`, "10A", s));
    const result = exams({ dates: DATES.slice(0, 3), papers });
    assert.equal(result.score.complete, true);
    assert.equal(new Set(result.rows.map(r => r.examDate)).size, 3);
    assert.deepEqual([result.score.firstDate, result.score.lastDate], ["2027-03-01", "2027-03-03"]);
  });

  it("leaves minGapDays free days between a section's papers", () => {
    const papers = [examPaper("a", "10A", "ENG"), examPaper("b", "10A", "MATH")];
    const result = exams({ dates: DATES.slice(0, 3), papers, rules: { minGapDays: 1 } });
    assert.deepEqual(
      result.rows.map(r => r.examDate),
      ["2027-03-01", "2027-03-03"]
    );
  });

  it("reports a window too short for the gap rule", () => {
    const papers = [examPaper("a", "10A", "ENG"), examPaper("b", "10A", "MATH")];
    const result = exams({ dates: DATES.slice(0, 2), papers, rules: { minGapDays: 1 } });
    assert.deepEqual(
      result.issues.map(i => [i.code, i.needed, i.available, i.schoolDays]),
      [["WINDOW_TOO_SHORT", 2, 1, 2]]
    );
    assert.deepEqual([result.score.placedPapers, result.unplaced[0].reasons], [1, { SECTION_BUSY: 1, GAP_RULE: 1 }]);
  });

  it("sits two papers a day in different sittings when allowed", () => {
    const papers = ["ENG", "MATH", "SCI", "SOC"].map(s => examPaper(`10A-${s}`, "10A", s));
    const result = exams({ dates: DATES.slice(0, 2), sessions: BOTH, papers, rules: { maxPapersPerDay: 2 } });
    assert.equal(result.score.complete, true);
    const sittings = result.rows.map(r => `${r.examDate} ${r.startTime}`);
    assert.equal(new Set(sittings).size, 4);
  });

  it("avoids a sitting overlapping another exam of the section", () => {
    const busy = [{ sectionId: "10A", date: DATES[0], startTime: "11:00", endTime: "12:00" }];
    const result = exams({ dates: DATES.slice(0, 2), papers: [examPaper("a", "10A", "ENG")], busy });
    assert.equal(dateOf(result, "a"), DATES[1]);

    const full = exams({ dates: DATES.slice(0, 1), papers: [examPaper("a", "10A", "ENG")], busy });
    assert.deepEqual(full.unplaced[0].reasons, { OTHER_EXAM: 1 });
  });

  it("ends a paper after its own duration, and reports one longer than every sitting", () => {
    const short = exams({ dates: DATES.slice(0, 1), papers: [examPaper("a", "10A", "ENG", { durationMinutes: 90 })] });
    assert.deepEqual(
      [short.rows[0].startTime, short.rows[0].endTime, short.rows[0].session],
      ["09:30", "11:00", "Morning"]
    );

    const long = exams({ dates: DATES.slice(0, 2), papers: [examPaper("a", "10A", "ENG", { durationMinutes: 240 })] });
    const tooLong = long.issues.find(i => i.code === "PAPER_TOO_LONG");
    assert.deepEqual([tooLong.needed, tooLong.available], [240, 180]);
    assert.deepEqual(long.unplaced[0].reasons, { TOO_LONG: 2 });
  });

  it("sits a class's subject together across its sections (align CLASS)", () => {
    const papers = ["10A", "10B", "10C"].flatMap(sec => ["ENG", "MATH"].map(s => examPaper(`${sec}-${s}`, sec, s)));
    const result = exams({ dates: DATES.slice(0, 2), papers });
    assert.equal(result.score.complete, true);
    for (const subject of ["ENG", "MATH"])
      assert.equal(new Set(result.rows.filter(r => r.paperId.endsWith(subject)).map(r => r.examDate)).size, 1);
    assert.equal(result.stats.grid.blocks, 2);
  });

  it("sits a subject together across classes with align SCHOOL, separately with NONE", () => {
    const papers = [examPaper("9A", "9A", "ENG", { classId: "C9" }), examPaper("10A", "10A", "ENG")];
    assert.equal(exams({ dates: DATES.slice(0, 2), papers, rules: { align: "SCHOOL" } }).stats.grid.blocks, 1);
    assert.equal(exams({ dates: DATES.slice(0, 2), papers, rules: { align: "NONE" } }).stats.grid.blocks, 2);
  });

  it("splits two papers of one section in the same block so they are not sat at once", () => {
    const papers = [examPaper("t", "10A", "SCI"), examPaper("u", "10A", "SCI")];
    const result = exams({ dates: DATES.slice(0, 2), papers });
    assert.equal(result.stats.grid.blocks, 2);
    assert.notEqual(dateOf(result, "t"), dateOf(result, "u"));
  });

  it("is deterministic for a seed and lists rows in date order", () => {
    const papers = ["10A", "10B"].flatMap(sec => ["ENG", "MATH", "SCI"].map(s => examPaper(`${sec}-${s}`, sec, s)));
    const a = exams({ dates: DATES, papers, seed: 9 });
    assert.deepEqual(a.rows, exams({ dates: DATES, papers, seed: 9 }).rows);
    const dates = a.rows.map(r => r.examDate);
    assert.deepEqual(dates, [...dates].sort());
  });
});
