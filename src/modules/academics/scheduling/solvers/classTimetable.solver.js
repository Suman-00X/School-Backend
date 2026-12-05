import { createRandom } from "../utils/random.util.js";
import { CLASS_WEIGHTS, CLASS_REASONS, buildClassModel } from "./classTimetableModel.solver.js";
import { createClassGrid } from "./classTimetableGrid.solver.js";
import { searchClassTimetable } from "./classTimetableSearch.solver.js";

/* Class timetable solver: places the weekly classes of the sections in scope on the week's
   grid (school days × teaching periods).

   Pure: no database and no HTTP. The input and output are plain JSON (the planner service
   builds the input from the school's data), and the same input and seed always give the
   same timetable, unless timeLimitMs cuts the search short (stats.timedOut).

   Input
     days      ISO weekdays with school, in order: [1, 2, 3, 4, 5, 6]
     periods   the bell schedule in order, breaks included: [{ id, periodNumber, name, isBreak }]
     lessons   what to place: [{ sectionId, subjectId, teacherId, perWeek, doubles, maxPerDay,
               preferredPeriods?, avoidPeriods? (period numbers), room? }]
               a double is two periods in a row with no break between them, counted in perWeek
     fixed     slots that stay where they are: [{ sectionId, subjectId, teacherId, weekday, periodId, room? }]
     blocked   cells nobody in scope may use: [{ kind: TEACHER | ROOM | SECTION, id, weekday, periodId,
               reason: LESSON (taught outside the scope) | UNAVAILABLE | CLOSED }]
     teacherLimits { [teacherId]: { maxPerDay?, maxConsecutive? } }
     defaults  { teacherMaxPerDay?, teacherMaxConsecutive? }
     weights   soft-rule weights (CLASS_WEIGHTS), seed, attempts, improveIterations, timeLimitMs

   Hard rules (never broken): a section, a teacher and a room hold one class at a time; blocked
   cells stay empty; a subject has at most maxPerDay periods a day in a section; a teacher has
   at most maxPerDay periods a day and maxConsecutive in a row (a break ends a run); a double
   sits in two joined periods.

   Soft rules (the cost; lower is better): a subject's classes spread over the week (spread),
   not back to back unless a double (adjacency), a section's day without free periods in the
   middle (holes), sections' days of similar length (balance), teachers without idle periods
   between classes (teacherGaps), preferred and avoided periods (preferences).

   Method: several greedy constructions (hardest classes first, each in its cheapest cell; a
   class with no free cell moves up to three others out of its way), the best one improved by
   simulated annealing (moves and swaps within a section), then a last try for what is left. */

export { CLASS_WEIGHTS, CLASS_REASONS };

export const solveClassTimetable = input => {
  const startedAt = Date.now();
  const weights = { ...CLASS_WEIGHTS, ...input.weights };
  const seed = input.seed ?? 1;
  const rand = createRandom(seed);
  const attempts = input.attempts ?? 8;
  const timeLimitMs = input.timeLimitMs ?? 20_000;

  const model = buildClassModel(input);
  const { days, D, teaching, P, S, rooms, groupInfo, issues, nSec, nTea } = model;
  const grid = createClassGrid(model, weights);
  const { fits, totalCost, unplacedOf } = grid;
  const { best, movable, it, attemptsRun, timedOut } = searchClassTimetable(model, grid, {
    input,
    rand,
    attempts,
    timeLimitMs,
    startedAt
  });

  /* ---------- result ---------- */
  const breakdown = { spread: 0, adjacency: 0, holes: 0, balance: 0, teacherGaps: 0, preferences: 0 };
  const cost = totalCost(breakdown);
  breakdown.balance = Math.round(breakdown.balance * 100) / 100;

  const placements = [];
  for (const u of movable) {
    if (u.slot < 0) continue;
    const info = groupInfo[u.group];
    const d = Math.floor(u.slot / P);
    for (let k = 0; k < u.len; k++) {
      placements.push({
        sectionId: info.sectionId,
        subjectId: info.subjectId,
        teacherId: info.teacherId,
        weekday: days[d],
        periodId: teaching[(u.slot % P) + k].id,
        room: u.room >= 0 ? rooms.ids[u.room] : null,
        double: u.len === 2
      });
    }
  }

  /* What could not be placed, and why (each cell of the week's first failing rule) */
  const unplacedByGroup = new Map();
  for (const u of unplacedOf()) {
    const entry = unplacedByGroup.get(u.group) ?? {
      ...groupInfo[u.group],
      missingPeriods: 0,
      missingDoubles: 0,
      reasons: {}
    };
    entry.missingPeriods += u.len;
    if (u.len === 2) entry.missingDoubles++;
    if (!Object.keys(entry.reasons).length) {
      for (let s = 0; s < S; s++) {
        const code = CLASS_REASONS[fits(u, s)];
        if (code !== "OK") entry.reasons[code] = (entry.reasons[code] ?? 0) + 1;
      }
    }
    unplacedByGroup.set(u.group, entry);
  }

  const requiredPeriods = movable.reduce((sum, u) => sum + u.len, 0);
  return {
    placements,
    unplaced: [...unplacedByGroup.values()],
    issues,
    score: {
      cost: Math.round(cost * 100) / 100,
      breakdown,
      requiredPeriods,
      placedPeriods: requiredPeriods - best.missing,
      complete: best.missing === 0
    },
    stats: {
      seed,
      attempts: attemptsRun,
      improveIterations: it,
      elapsedMs: Date.now() - startedAt,
      timedOut,
      grid: { days: D, teachingPeriods: P, cells: S, sections: nSec, teachers: nTea }
    }
  };
};
