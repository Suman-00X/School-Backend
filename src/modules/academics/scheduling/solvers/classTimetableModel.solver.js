/* Class timetable solver, phase 1: the model. Turns the plain JSON input (see
   classTimetable.solver.js) into indexed sections, teachers, rooms and units, the empty
   grids with the blocked cells, the teacher limits, and the up-front capacity issues. */

export const CLASS_WEIGHTS = Object.freeze({
  spread: 10,
  adjacency: 4,
  holes: 6,
  balance: 1,
  teacherGaps: 2,
  preferences: 3
});

/* Why a class could not go in a cell (the planner words them) */
export const CLASS_REASONS = Object.freeze([
  "OK",
  "SECTION_FULL",
  "SECTION_CLOSED",
  "TEACHER_BUSY",
  "TEACHER_UNAVAILABLE",
  "ROOM_BUSY",
  "SUBJECT_DAILY_LIMIT",
  "TEACHER_DAILY_LIMIT",
  "TEACHER_CONSECUTIVE_LIMIT",
  "NO_ROOM_FOR_DOUBLE"
]);
export const R = Object.fromEntries(CLASS_REASONS.map((code, i) => [code, i]));

export const FREE = -1;
/* Taken outside the scope (a lesson of another section) or closed */
export const BLOCKED = -2;
/* The teacher is not available (not teaching, so not a lesson for daily loads) */
export const UNAVAILABLE = -3;

export const buildClassModel = input => {
  /* ---------- the grid ---------- */
  const days = input.days;
  const D = days.length;
  const teaching = input.periods.filter(p => !p.isBreak);
  const P = teaching.length;
  const S = D * P;
  const bellIndex = new Map(input.periods.map((p, i) => [p.id, i]));
  const periodIndex = new Map(teaching.map((p, i) => [p.id, i]));
  const periodByNumber = new Map(teaching.map((p, i) => [p.periodNumber, i]));
  const dayIndex = new Map(days.map((weekday, i) => [weekday, i]));
  /* joined[p]: teaching periods p and p + 1 follow each other with no break between */
  const joined = teaching.map((p, i) => i + 1 < P && bellIndex.get(teaching[i + 1].id) === bellIndex.get(p.id) + 1);
  const cellOf = (weekday, periodId) =>
    dayIndex.has(weekday) && periodIndex.has(periodId) ? dayIndex.get(weekday) * P + periodIndex.get(periodId) : -1;

  const indexer = () => {
    const ids = [];
    const index = new Map();
    return {
      ids,
      of: id => {
        if (!index.has(id)) {
          index.set(id, ids.length);
          ids.push(id);
        }
        return index.get(id);
      },
      has: id => index.has(id),
      get: id => index.get(id)
    };
  };
  const sections = indexer();
  const teachers = indexer();
  const rooms = indexer();
  const groups = indexer();
  const groupInfo = [];
  const groupOf = (sectionId, subjectId, teacherId) => {
    const key = `${sectionId}|${subjectId}`;
    const g = groups.of(key);
    groupInfo[g] ??= { sectionId, subjectId, teacherId };
    return g;
  };

  for (const lesson of input.lessons) sections.of(lesson.sectionId);
  for (const slot of input.fixed) sections.of(slot.sectionId);

  /* ---------- units: one per class to place (a double is one unit of two periods) ---------- */
  const units = [];
  const periodSet = numbers => {
    const set = new Set((numbers ?? []).map(n => periodByNumber.get(n)).filter(p => p !== undefined));
    return set.size ? set : null;
  };
  const issues = [];
  for (const lesson of input.lessons) {
    const g = groupOf(lesson.sectionId, lesson.subjectId, lesson.teacherId);
    const base = {
      group: g,
      sec: sections.of(lesson.sectionId),
      teacher: lesson.teacherId ? teachers.of(lesson.teacherId) : -1,
      room: lesson.room ? rooms.of(lesson.room) : -1,
      pref: periodSet(lesson.preferredPeriods),
      avoid: periodSet(lesson.avoidPeriods),
      maxPerDay: lesson.maxPerDay ?? P,
      fixed: false,
      slot: -1
    };
    const doubles = Math.min(lesson.doubles ?? 0, Math.floor(lesson.perWeek / 2));
    for (let k = 0; k < doubles; k++) units.push({ ...base, idx: units.length, len: 2 });
    for (let k = 0; k < lesson.perWeek - 2 * doubles; k++) units.push({ ...base, idx: units.length, len: 1 });
  }
  const fixedUnits = [];
  for (const slot of input.fixed) {
    const cell = cellOf(slot.weekday, slot.periodId);
    if (cell < 0) continue;
    const unit = {
      idx: units.length,
      group: groupOf(slot.sectionId, slot.subjectId, slot.teacherId),
      sec: sections.of(slot.sectionId),
      teacher: slot.teacherId ? teachers.of(slot.teacherId) : -1,
      room: slot.room ? rooms.of(slot.room) : -1,
      pref: null,
      avoid: null,
      maxPerDay: Infinity,
      fixed: true,
      len: 1,
      slot: cell,
      home: cell
    };
    units.push(unit);
    fixedUnits.push(unit);
  }
  for (const b of input.blocked) {
    if (b.kind === "TEACHER") teachers.of(b.id);
    else if (b.kind === "ROOM") rooms.of(b.id);
  }

  const nSec = sections.ids.length;
  const nTea = teachers.ids.length;
  const nRoom = rooms.ids.length;
  const nGroup = groups.ids.length;

  /* Limits per teacher (periods a day, periods in a row) */
  const teacherMaxPerDay = new Int16Array(nTea);
  const teacherMaxRun = new Int16Array(nTea);
  for (let t = 0; t < nTea; t++) {
    const own = input.teacherLimits?.[teachers.ids[t]] ?? {};
    teacherMaxPerDay[t] = own.maxPerDay ?? input.defaults?.teacherMaxPerDay ?? P;
    teacherMaxRun[t] = own.maxConsecutive ?? input.defaults?.teacherMaxConsecutive ?? P;
  }

  /* Empty grids with only the blocked cells: every attempt starts from these */
  const baseSec = new Int32Array(nSec * S).fill(FREE);
  const baseTea = new Int32Array(nTea * S).fill(FREE);
  const baseRoom = new Int32Array(nRoom * S).fill(FREE);
  for (const b of input.blocked) {
    const cell = cellOf(b.weekday, b.periodId);
    if (cell < 0) continue;
    if (b.kind === "TEACHER") {
      const at = teachers.get(b.id) * S + cell;
      if (b.reason === "UNAVAILABLE") {
        if (baseTea[at] === FREE) baseTea[at] = UNAVAILABLE;
      } else baseTea[at] = BLOCKED;
    } else if (b.kind === "ROOM") baseRoom[rooms.get(b.id) * S + cell] = BLOCKED;
    else if (b.kind === "SECTION" && sections.has(b.id)) baseSec[sections.get(b.id) * S + cell] = BLOCKED;
  }
  const baseTeaLoad = new Int16Array(nTea * D);
  for (let t = 0; t < nTea; t++) {
    for (let s = 0; s < S; s++) if (baseTea[t * S + s] === BLOCKED) baseTeaLoad[t * D + Math.floor(s / P)]++;
  }

  /* Demand above capacity can never fit: say so up front (the search still places what it can) */
  const secNeed = new Int32Array(nSec);
  const teaNeed = new Int32Array(nTea);
  const roomNeed = new Int32Array(nRoom);
  for (const u of units) {
    secNeed[u.sec] += u.len;
    if (u.teacher >= 0) teaNeed[u.teacher] += u.len;
    if (u.room >= 0) roomNeed[u.room] += u.len;
  }
  const countIn = (grid, row, value) => {
    let n = 0;
    for (let s = 0; s < S; s++) if (grid[row * S + s] === value) n++;
    return n;
  };
  for (let sec = 0; sec < nSec; sec++) {
    const available = S - countIn(baseSec, sec, BLOCKED);
    if (secNeed[sec] > available) {
      issues.push({
        severity: "ERROR",
        code: "SECTION_OVERLOADED",
        sectionId: sections.ids[sec],
        needed: secNeed[sec],
        available
      });
    }
  }
  for (let t = 0; t < nTea; t++) {
    const outside = countIn(baseTea, t, BLOCKED);
    const available = S - countIn(baseTea, t, UNAVAILABLE) - outside;
    if (teaNeed[t] > available) {
      issues.push({
        severity: "ERROR",
        code: "TEACHER_OVERLOADED",
        teacherId: teachers.ids[t],
        needed: teaNeed[t],
        available,
        taughtOutsideScope: outside
      });
    } else if (teaNeed[t] + outside > D * teacherMaxPerDay[t]) {
      issues.push({
        severity: "ERROR",
        code: "TEACHER_DAILY_LIMIT_TOO_LOW",
        teacherId: teachers.ids[t],
        needed: teaNeed[t] + outside,
        available: D * teacherMaxPerDay[t]
      });
    }
  }
  for (let r = 0; r < nRoom; r++) {
    const available = S - countIn(baseRoom, r, BLOCKED);
    if (roomNeed[r] > available)
      issues.push({ severity: "ERROR", code: "ROOM_OVERLOADED", room: rooms.ids[r], needed: roomNeed[r], available });
  }
  for (const lesson of input.lessons) {
    const maxPerDay = lesson.maxPerDay ?? P;
    if (lesson.perWeek > D * maxPerDay) {
      issues.push({
        severity: "ERROR",
        code: "SUBJECT_DAILY_LIMIT_TOO_LOW",
        sectionId: lesson.sectionId,
        subjectId: lesson.subjectId,
        needed: lesson.perWeek,
        available: D * maxPerDay
      });
    }
  }
  if (units.some(u => u.len === 2) && !joined.some(Boolean)) {
    issues.push({
      severity: "ERROR",
      code: "NO_DOUBLE_PERIODS",
      needed: units.filter(u => u.len === 2).length,
      available: 0
    });
  }

  /* What each section needs over the week, for the balance rule */
  const secTarget = new Float64Array(nSec);
  for (const u of units) secTarget[u.sec] += u.len;
  for (let i = 0; i < nSec; i++) secTarget[i] /= D || 1;

  return {
    days,
    D,
    teaching,
    P,
    S,
    joined,
    sections,
    teachers,
    rooms,
    groupInfo,
    units,
    fixedUnits,
    issues,
    nSec,
    nTea,
    nRoom,
    nGroup,
    teacherMaxPerDay,
    teacherMaxRun,
    baseSec,
    baseTea,
    baseRoom,
    baseTeaLoad,
    secTarget
  };
};
