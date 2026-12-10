/* Attendance arithmetic (attendance/services/attendanceCalculation.service.js) and the
   low-attendance rule built on it (lowAttendance.service.js): day weights (present / late 1,
   half day 0.5, excused out of the denominator), forenoon + afternoon sessions, period-wise
   days against the school's threshold, unmarked days, totals and the 1-decimal percentage,
   then the 75% threshold boundary (compared unrounded), the minimum counted days, marked-day denominators and
   the days needed to recover.

     node --test test/unit/academics/attendance-calculation.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  dayOf,
  emptyCounts,
  modeSegments,
  exactPercentageOf,
  exactPercentOf,
  percentOf,
  registerKey,
  summariseDays,
  summariseTotals
} from "../../../src/modules/academics/attendance/services/attendanceCalculation.service.js";
import { isolateModules } from "./helpers/isolate.js";

const LOW = "src/modules/academics/attendance/services/lowAttendance.service.js";
const load = isolateModules({
  files: { [LOW]: ["./attendanceCalculation.service.js", "../../../../common/utils/number.util.js"] }
});
const { isLow, lowAmong, markedTotals, toRecover } = await load(LOW);

/* ---------- fixtures ---------- */

const DAY = [{ kind: "DAY" }];
const SESSIONS = [{ kind: "FORENOON" }, { kind: "AFTERNOON" }];
const periods = subjects =>
  subjects.map((subjectId, i) => ({ kind: "PERIOD", periodNumber: i + 1, subjectId, subjectName: subjectId }));
const marks = entries => new Map(Object.entries(entries).map(([key, status]) => [key, { status }]));
const daily = status => dayOf(DAY, marks(status ? { DAY: status } : {}), 50);
/* n days of each status, on the DAY register */
const days = counts =>
  Object.entries(counts).flatMap(([status, n]) =>
    Array.from({ length: n }, () => daily(status === "UNMARKED" ? null : status))
  );

/* ---------- days ---------- */

describe("registerKey and percentOf", () => {
  it("names the registers of a day DAY, FN, AN and P1..", () => {
    assert.deepEqual(
      [{ kind: "DAY" }, { kind: "FORENOON" }, { kind: "AFTERNOON" }, { kind: "PERIOD", periodNumber: 3 }].map(
        registerKey
      ),
      ["DAY", "FN", "AN", "P3"]
    );
  });

  it("rounds to one decimal, half up, and is null for an empty denominator", () => {
    assert.equal(percentOf(2, 3), 66.7);
    assert.equal(percentOf(149, 200), 74.5);
    /* 74.95% shows as 75% (threshold checks use exactPercentOf) */
    assert.equal(percentOf(1499, 2000), 75);
    assert.equal(percentOf(1498, 2000), 74.9);
    assert.equal(percentOf(0, 0), null);
    assert.equal(percentOf(5, 0), null);
  });

  it("keeps the exact percentage for threshold checks: 74.95% stays below 75%", () => {
    assert.ok(exactPercentOf(1499, 2000) < 75);
    assert.ok(Math.abs(exactPercentOf(1499, 2000) - 74.95) < 1e-9);
    assert.equal(exactPercentOf(15, 20), 75);
    assert.equal(exactPercentOf(0, 0), null);
  });

  it("gives a summary's exact percentage on its basis (days, or periods in a period-wise year)", () => {
    assert.ok(Math.abs(exactPercentageOf({ basis: "DAYS", attendedDays: 1499, countableDays: 2000 }) - 74.95) < 1e-9);
    const periods = { held: 40, attended: 29, excused: 2 };
    assert.equal(exactPercentageOf({ basis: "PERIODS", periods, attendedDays: 4, countableDays: 6 }), (29 / 38) * 100);
    assert.equal(exactPercentageOf({ basis: "DAYS", attendedDays: 0, countableDays: 0 }), null);
  });
});

describe("dayOf: one register a day", () => {
  it("weights PRESENT and LATE 1, HALF_DAY 0.5, ABSENT 0", () => {
    assert.deepEqual(daily("PRESENT"), { status: "PRESENT", credit: 1, countable: 1 });
    assert.deepEqual(daily("LATE"), { status: "LATE", credit: 1, countable: 1 });
    assert.deepEqual(daily("HALF_DAY"), { status: "HALF_DAY", credit: 0.5, countable: 1 });
    assert.deepEqual(daily("ABSENT"), { status: "ABSENT", credit: 0, countable: 1 });
  });

  it("leaves an EXCUSED day out of the denominator", () => {
    assert.deepEqual(daily("EXCUSED"), { status: "EXCUSED", credit: 0, countable: 0 });
  });

  it("counts an unmarked day against nothing (credit 0, countable 0, D-30)", () => {
    assert.deepEqual(daily(null), { status: null, credit: 0, countable: 0 });
  });
});

describe("dayOf: forenoon and afternoon", () => {
  const session = entries => dayOf(SESSIONS, marks(entries), 50);

  it("is a full day only when both halves are attended", () => {
    assert.deepEqual(session({ FN: "PRESENT", AN: "PRESENT" }), { status: "PRESENT", credit: 1, countable: 1 });
    assert.deepEqual(session({ FN: "PRESENT", AN: "LATE" }), { status: "LATE", credit: 1, countable: 1 });
  });

  it("is a half day with one half absent", () => {
    assert.deepEqual(session({ FN: "PRESENT", AN: "ABSENT" }), { status: "HALF_DAY", credit: 0.5, countable: 1 });
  });

  it("counts a session not taken against nothing (D-30)", () => {
    assert.deepEqual(session({ FN: "PRESENT" }), { status: "PRESENT", credit: 0.5, countable: 0.5 });
    assert.deepEqual(session({ AN: "ABSENT" }), { status: "ABSENT", credit: 0, countable: 0.5 });
    assert.deepEqual(session({ FN: "EXCUSED" }), { status: "EXCUSED", credit: 0, countable: 0 });
  });

  it("counts a half-day mark in a session as a quarter day", () => {
    assert.deepEqual(session({ FN: "HALF_DAY", AN: "PRESENT" }), { status: "HALF_DAY", credit: 0.75, countable: 1 });
  });

  it("excuses half a day, and is PRESENT when the other half is attended", () => {
    assert.deepEqual(session({ FN: "EXCUSED", AN: "PRESENT" }), { status: "PRESENT", credit: 0.5, countable: 0.5 });
    assert.deepEqual(session({ FN: "EXCUSED", AN: "ABSENT" }), { status: "ABSENT", credit: 0, countable: 0.5 });
    assert.deepEqual(session({ FN: "EXCUSED", AN: "EXCUSED" }), { status: "EXCUSED", credit: 0, countable: 0 });
  });
});

describe("dayOf: period-wise days", () => {
  const SIX = periods(["MATH", "MATH", "ENG", "SCI", "SCI", "HIN"]);
  const take = (statuses, threshold = 50) =>
    dayOf(SIX, marks(Object.fromEntries(statuses.map((s, i) => [`P${i + 1}`, s]).filter(([, s]) => s))), threshold);

  it("is PRESENT when attended periods reach the threshold exactly (3 of 6 at 50%)", () => {
    const day = take(["PRESENT", "PRESENT", "PRESENT", "ABSENT", "ABSENT", "ABSENT"]);
    assert.deepEqual([day.status, day.credit, day.countable], ["PRESENT", 1, 1]);
    assert.deepEqual(day.periods, { held: 6, attended: 3, excused: 0 });
  });

  it("is ABSENT just below the threshold (2.5 of 6)", () => {
    const day = take(["PRESENT", "PRESENT", "HALF_DAY", "ABSENT", "ABSENT", "ABSENT"]);
    assert.deepEqual([day.status, day.credit], ["ABSENT", 0]);
  });

  it("leaves excused periods out of the threshold's denominator", () => {
    /* 2 of the 4 periods not excused: 50% */
    const day = take(["EXCUSED", "EXCUSED", "PRESENT", "PRESENT", "ABSENT", "ABSENT"]);
    assert.equal(day.status, "PRESENT");
    assert.equal(take(["EXCUSED", "EXCUSED", "PRESENT", "PRESENT", "ABSENT", "ABSENT"], 75).status, "ABSENT");
  });

  it("counts an untaken period as held but not attended", () => {
    const day = take(["PRESENT", "PRESENT", "PRESENT", null, null, null]);
    assert.deepEqual(day.periods, { held: 6, attended: 3, excused: 0 });
  });

  it("is EXCUSED when every period is excused", () => {
    const day = take(Array(6).fill("EXCUSED"));
    assert.deepEqual([day.status, day.credit, day.countable], ["EXCUSED", 0, 0]);
  });

  it("tallies each subject's periods", () => {
    const day = take(["PRESENT", "ABSENT", "PRESENT", "LATE", "PRESENT", "ABSENT"]);
    assert.deepEqual(
      day.subjects.map(s => [s.subjectId, s.held, s.attended]),
      [
        ["MATH", 2, 1],
        ["ENG", 1, 1],
        ["SCI", 2, 2],
        ["HIN", 1, 0]
      ]
    );
  });
});

/* ---------- totals ---------- */

describe("summariseDays", () => {
  it("adds credits over countable days: 18 present, 2 half days, 4 absent, 1 excused", () => {
    const totals = summariseDays(days({ PRESENT: 18, HALF_DAY: 2, ABSENT: 4, EXCUSED: 1 }));
    assert.deepEqual(
      [totals.workingDays, totals.marked, totals.attendedDays, totals.countableDays, totals.percentage],
      [25, 25, 19, 24, 79.2]
    );
    assert.deepEqual(totals.counts, { PRESENT: 18, ABSENT: 4, LATE: 0, HALF_DAY: 2, EXCUSED: 1 });
    assert.equal(totals.basis, "DAYS");
  });

  it("leaves unmarked working days out of the denominator, and reports them apart", () => {
    const totals = summariseDays(days({ PRESENT: 15, ABSENT: 5, UNMARKED: 5 }));
    assert.deepEqual(
      [totals.workingDays, totals.marked, totals.unmarked, totals.countableDays, totals.percentage],
      [25, 20, 5, 20, 75]
    );
  });

  it("has no percentage with no countable day (every day excused, or none)", () => {
    assert.equal(summariseDays(days({ EXCUSED: 3 })).percentage, null);
    assert.equal(summariseDays([]).percentage, null);
  });

  it("uses the period percentage when every day was period-wise", () => {
    const SIX = periods(["MATH", "ENG", "SCI", "SOC", "HIN", "PE"]);
    const at = statuses => dayOf(SIX, marks(Object.fromEntries(statuses.map((s, i) => [`P${i + 1}`, s]))), 50);
    const week = [
      at(["PRESENT", "PRESENT", "PRESENT", "PRESENT", "PRESENT", "PRESENT"]),
      at(["PRESENT", "PRESENT", "ABSENT", "ABSENT", "ABSENT", "ABSENT"])
    ];
    const byDays = summariseDays(week);
    const byPeriods = summariseDays(week, { periodWise: true });
    assert.deepEqual([byDays.basis, byDays.percentage], ["DAYS", 50]);
    assert.deepEqual([byPeriods.basis, byPeriods.percentage], ["PERIODS", 66.7]);
    assert.deepEqual(byPeriods.periods, { held: 12, attended: 8, excused: 0, percentage: 66.7 });
    assert.deepEqual(
      byPeriods.subjects.map(s => [s.name, s.percentage, s.daysAttended]),
      [
        ["ENG", 100, 2],
        ["HIN", 50, 1],
        ["MATH", 100, 2],
        ["PE", 50, 1],
        ["SCI", 50, 1],
        ["SOC", 50, 1]
      ]
    );
  });

  it("stays on days when asked for periods but no period was taken", () => {
    assert.equal(summariseDays(days({ PRESENT: 2 }), { periodWise: true }).basis, "DAYS");
  });
});

describe("summariseTotals (database totals)", () => {
  it("matches summariseDays for the same days", () => {
    const fromDays = summariseDays(days({ PRESENT: 18, HALF_DAY: 2, ABSENT: 4, EXCUSED: 1, UNMARKED: 3 }));
    const fromTotals = summariseTotals(
      { marked: 25, present: 18, absent: 4, late: 0, halfDay: 2, excused: 1, credit: 19, countable: 24 },
      28
    );
    for (const key of ["workingDays", "marked", "unmarked", "attendedDays", "countableDays", "percentage", "counts"])
      assert.deepEqual(fromTotals[key], fromDays[key], key);
  });

  it("counts every working day as unmarked with no totals, and has no percentage", () => {
    const totals = summariseTotals(undefined, 10);
    assert.deepEqual([totals.marked, totals.unmarked, totals.countableDays, totals.percentage], [0, 10, 0, null]);
    assert.deepEqual(totals.counts, emptyCounts());
  });

  it("uses the periods when period-wise", () => {
    const totals = summariseTotals(
      { marked: 2, credit: 1, countable: 2, periodDays: 2, periodsHeld: 16, periodsAttended: 12, periodsExcused: 0 },
      2,
      { periodWise: true }
    );
    assert.deepEqual([totals.basis, totals.percentage, totals.dayPercentage], ["PERIODS", 75, 50]);
  });
});

describe("modeSegments", () => {
  it("groups consecutive days with the same mode", () => {
    assert.deepEqual(modeSegments(["d1", "d2", "d3", "d4"], ["DAILY", "DAILY", "PERIOD_WISE", "DAILY"]), [
      { mode: "DAILY", from: "d1", to: "d2" },
      { mode: "PERIOD_WISE", from: "d3", to: "d3" },
      { mode: "DAILY", from: "d4", to: "d4" }
    ]);
    assert.deepEqual(modeSegments([], []), []);
  });
});

/* ---------- low attendance ---------- */

const RULE = { threshold: 75, minDays: 10 };
const markedOf = counts => markedTotals(summariseDays(days(counts)));

describe("low attendance: marked days only", () => {
  it("leaves unmarked days out of the denominator, as the summary does", () => {
    const summary = summariseDays(days({ PRESENT: 15, ABSENT: 5, UNMARKED: 10 }));
    assert.equal(summary.percentage, 75);
    const marked = markedTotals(summary);
    assert.deepEqual([marked.countedDays, marked.attended, marked.percentage, marked.unit], [20, 15, 75, "DAYS"]);
    assert.equal(marked.exactPercentage, exactPercentageOf(summary));
  });

  it("uses the periods taken in a period-wise year", () => {
    const marked = markedTotals({
      basis: "PERIODS",
      periods: { held: 40, attended: 29, excused: 2 },
      attendedDays: 4,
      countableDays: 5,
      unmarked: 1
    });
    assert.deepEqual([marked.unit, marked.attended, marked.countable, marked.percentage], ["PERIODS", 29, 38, 76.3]);
    assert.equal(marked.countedDays, 5);
  });
});

describe("low attendance: the 75% threshold", () => {
  it("is not low at exactly 75%", () => {
    assert.equal(isLow(RULE, markedOf({ PRESENT: 15, ABSENT: 5 })), false);
  });

  it("is low just under 75% (74.5%)", () => {
    const marked = markedOf({ PRESENT: 149, ABSENT: 51 });
    assert.equal(marked.percentage, 74.5);
    assert.equal(isLow(RULE, marked), true);
  });

  it("compares the unrounded percentage: 74.95% shows as 75% but is low, as is 74.9%", () => {
    const marked = markedOf({ PRESENT: 1499, ABSENT: 501 });
    assert.equal(marked.percentage, 75);
    assert.equal(isLow(RULE, marked), true);
    assert.equal(isLow(RULE, markedOf({ PRESENT: 1498, ABSENT: 502 })), true);
    assert.equal(isLow(RULE, markedOf({ PRESENT: 1500, ABSENT: 500 })), false);
  });

  it("waits for the minimum counted days", () => {
    assert.equal(isLow(RULE, markedOf({ PRESENT: 4, ABSENT: 5 })), false);
    assert.equal(isLow(RULE, markedOf({ PRESENT: 4, ABSENT: 6 })), true);
  });

  it("counts half days as half (8 present + 4 half days of 12 = 83.3%)", () => {
    const marked = markedOf({ PRESENT: 8, HALF_DAY: 4 });
    assert.deepEqual([marked.percentage, isLow(RULE, marked)], [83.3, false]);
  });

  it("does not count excused days toward the minimum", () => {
    assert.equal(isLow(RULE, markedOf({ ABSENT: 9, EXCUSED: 5 })), false);
  });

  it("is never low with no percentage", () => {
    assert.equal(isLow({ threshold: 75, minDays: 0 }, markedOf({ EXCUSED: 3 })), false);
  });
});

describe("low attendance: days to recover", () => {
  it("is the full days in a row that bring the student back to the threshold", () => {
    /* 14 of 20 (70%): 4 more full days make 18 of 24 = 75% */
    assert.deepEqual(toRecover(RULE, { unit: "DAYS", attended: 14, countable: 20 }), { unit: "DAYS", count: 4 });
    /* (3 more would be 17 of 23 = 73.9%) */
  });

  it("is at least 1, and in periods for a period-wise year", () => {
    assert.deepEqual(toRecover(RULE, { unit: "PERIODS", attended: 74.9, countable: 100 }), {
      unit: "PERIODS",
      count: 1
    });
  });

  it("is null when the threshold is 100% (never reachable after an absence)", () => {
    assert.equal(toRecover({ threshold: 100, minDays: 1 }, { unit: "DAYS", attended: 9, countable: 10 }), null);
  });
});

describe("low attendance: a section's list", () => {
  it("lists only students under the threshold, lowest first", () => {
    const student = (studentId, counts) => ({ studentId, rollNumber: studentId, ...summariseDays(days(counts)) });
    const list = lowAmong(RULE, [
      student("A", { PRESENT: 14, ABSENT: 6 }),
      student("B", { PRESENT: 20 }),
      student("C", { PRESENT: 10, ABSENT: 10 }),
      student("D", { PRESENT: 1, ABSENT: 2 })
    ]);
    assert.deepEqual(
      list.map(s => [s.studentId, s.percentage, s.toRecover.count]),
      [
        ["C", 50, 20],
        ["A", 70, 4]
      ]
    );
  });
});
