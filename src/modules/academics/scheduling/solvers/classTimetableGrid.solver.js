/* Class timetable solver, phase 2: the live grids. Journaled placement moves (so a failed
   try can be rolled back), the hard-rule check (fits) and the soft-rule cost. */
import { R, FREE, BLOCKED, UNAVAILABLE } from "./classTimetableModel.solver.js";

export const createClassGrid = (model, weights) => {
  const {
    D,
    P,
    S,
    joined,
    units,
    fixedUnits,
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
  } = model;

  const secGrid = new Int32Array(nSec * S);
  const teaGrid = new Int32Array(nTea * S);
  const roomGrid = new Int32Array(nRoom * S);
  const groupDay = new Int16Array(nGroup * D);
  const teaLoad = new Int16Array(nTea * D);

  /* ---------- moves (journaled, so a failed try can be rolled back) ---------- */
  const journal = [];

  const write = (u, s, value) => {
    const d = Math.floor(s / P);
    for (let k = 0; k < u.len; k++) {
      secGrid[u.sec * S + s + k] = value;
      if (u.teacher >= 0) teaGrid[u.teacher * S + s + k] = value;
      if (u.room >= 0) roomGrid[u.room * S + s + k] = value;
    }
    const step = value === FREE ? -u.len : u.len;
    groupDay[u.group * D + d] += step;
    if (u.teacher >= 0) teaLoad[u.teacher * D + d] += step;
  };

  const assignRaw = (u, s) => {
    if (u.slot >= 0) write(u, u.slot, FREE);
    u.slot = s;
    if (s >= 0) write(u, s, u.idx);
  };

  const assign = (u, s) => {
    journal.push(u.idx, u.slot);
    assignRaw(u, s);
  };

  const rollback = mark => {
    while (journal.length > mark) {
      const old = journal.pop();
      assignRaw(units[journal.pop()], old);
    }
  };

  const reset = () => {
    secGrid.set(baseSec);
    teaGrid.set(baseTea);
    roomGrid.set(baseRoom);
    groupDay.fill(0);
    teaLoad.set(baseTeaLoad);
    for (const u of units) u.slot = -1;
    journal.length = 0;
    for (const u of fixedUnits) assignRaw(u, u.home);
  };

  const isLesson = cell => cell >= 0 || cell === BLOCKED;

  /* 0 when u can sit at s now, else the reason (CLASS_REASONS) */
  const fits = (u, s) => {
    const p = s % P;
    const d = (s - p) / P;
    if (p + u.len > P || (u.len === 2 && !joined[p])) return R.NO_ROOM_FOR_DOUBLE;
    for (let k = 0; k < u.len; k++) {
      const sc = secGrid[u.sec * S + s + k];
      if (sc !== FREE) return sc === BLOCKED ? R.SECTION_CLOSED : R.SECTION_FULL;
    }
    if (u.teacher >= 0) {
      for (let k = 0; k < u.len; k++) {
        const tc = teaGrid[u.teacher * S + s + k];
        if (tc !== FREE) return tc === UNAVAILABLE ? R.TEACHER_UNAVAILABLE : R.TEACHER_BUSY;
      }
    }
    if (u.room >= 0) {
      for (let k = 0; k < u.len; k++) if (roomGrid[u.room * S + s + k] !== FREE) return R.ROOM_BUSY;
    }
    if (groupDay[u.group * D + d] + u.len > u.maxPerDay) return R.SUBJECT_DAILY_LIMIT;
    if (u.teacher >= 0) {
      const t = u.teacher;
      if (teaLoad[t * D + d] + u.len > teacherMaxPerDay[t]) return R.TEACHER_DAILY_LIMIT;
      if (teacherMaxRun[t] < P) {
        const row = t * S + d * P;
        let run = u.len;
        for (let q = p - 1; q >= 0 && joined[q] && isLesson(teaGrid[row + q]); q--) run++;
        for (let q = p + u.len; q < P && joined[q - 1] && isLesson(teaGrid[row + q]); q++) run++;
        if (run > teacherMaxRun[t]) return R.TEACHER_CONSECUTIVE_LIMIT;
      }
    }
    return R.OK;
  };

  /* ---------- the cost ---------- */
  const scratch = new Int16Array(nGroup);
  const touched = [];

  const sectionDayCost = (sec, d, acc) => {
    const row = sec * S + d * P;
    let spread = 0;
    let adjacency = 0;
    let first = -1;
    let last = -1;
    let filled = 0;
    let free = 0;
    let prev = FREE;
    for (let p = 0; p < P; p++) {
      const cell = secGrid[row + p];
      if (cell < 0) {
        if (cell === FREE && first >= 0) free++;
        prev = cell;
        continue;
      }
      if (first < 0) first = p;
      last = p;
      filled++;
      if (cell !== prev) {
        const g = units[cell].group;
        if (scratch[g]++ === 0) touched.push(g);
        else spread++;
        if (prev >= 0 && joined[p - 1] && units[prev].group === g) adjacency++;
      }
      prev = cell;
    }
    for (const g of touched) scratch[g] = 0;
    touched.length = 0;
    /* free cells counted after the last class are not holes */
    let trailing = 0;
    for (let p = P - 1; p > last && last >= 0; p--) if (secGrid[row + p] === FREE) trailing++;
    const holes = Math.max(0, free - trailing);
    const balance = filled ? (filled - secTarget[sec]) ** 2 : 0;
    if (acc) {
      acc.spread += spread;
      acc.adjacency += adjacency;
      acc.holes += holes;
      acc.balance += balance;
    }
    return weights.spread * spread + weights.adjacency * adjacency + weights.holes * holes + weights.balance * balance;
  };

  const teacherDayCost = (t, d, acc) => {
    const row = t * S + d * P;
    let first = -1;
    let last = -1;
    let busy = 0;
    for (let p = 0; p < P; p++) {
      if (!isLesson(teaGrid[row + p])) continue;
      if (first < 0) first = p;
      last = p;
      busy++;
    }
    const gaps = busy ? last - first + 1 - busy : 0;
    if (acc) acc.teacherGaps += gaps;
    return weights.teacherGaps * gaps;
  };

  const prefCost = (u, s, acc) => {
    if (s < 0 || (!u.pref && !u.avoid)) return 0;
    let misses = 0;
    for (let k = 0; k < u.len; k++) {
      const p = (s % P) + k;
      if (u.pref && !u.pref.has(p)) misses++;
      if (u.avoid && u.avoid.has(p)) misses++;
    }
    if (acc) acc.preferences += misses;
    return weights.preferences * misses;
  };

  /* Cost of the section-days and teacher-days a move touches: keys are [sec, day] / [teacher, day] */
  const regionCost = (secKeys, teaKeys) => {
    let cost = 0;
    for (let i = 0; i < secKeys.length; i += 2) cost += sectionDayCost(secKeys[i], secKeys[i + 1]);
    for (let i = 0; i < teaKeys.length; i += 2) cost += teacherDayCost(teaKeys[i], teaKeys[i + 1]);
    return cost;
  };

  const keysFor = (list, slots) => {
    const secKeys = [];
    const teaKeys = [];
    const add = (keys, a, d) => {
      for (let i = 0; i < keys.length; i += 2) if (keys[i] === a && keys[i + 1] === d) return;
      keys.push(a, d);
    };
    for (const u of list) {
      for (const s of slots) {
        if (s < 0) continue;
        const d = Math.floor(s / P);
        add(secKeys, u.sec, d);
        if (u.teacher >= 0) add(teaKeys, u.teacher, d);
      }
    }
    return [secKeys, teaKeys];
  };

  const totalCost = acc => {
    let cost = 0;
    for (let sec = 0; sec < nSec; sec++) for (let d = 0; d < D; d++) cost += sectionDayCost(sec, d, acc);
    for (let t = 0; t < nTea; t++) for (let d = 0; d < D; d++) cost += teacherDayCost(t, d, acc);
    for (const u of units) if (!u.fixed) cost += prefCost(u, u.slot, acc);
    return cost;
  };

  /* Cost change of putting the (unplaced) unit u at s, which must fit */
  const placeDelta = (u, s) => {
    const [secKeys, teaKeys] = keysFor([u], [s]);
    const before = regionCost(secKeys, teaKeys);
    assignRaw(u, s);
    const after = regionCost(secKeys, teaKeys);
    assignRaw(u, -1);
    return after - before + prefCost(u, s);
  };

  const unplacedOf = () => units.filter(u => !u.fixed && u.slot < 0);
  const missingPeriods = () => unplacedOf().reduce((sum, u) => sum + u.len, 0);

  const snapshot = () => Int32Array.from(units, u => u.slot);
  const load = slots => {
    reset();
    for (const u of units) if (!u.fixed && slots[u.idx] >= 0) assignRaw(u, slots[u.idx]);
    journal.length = 0;
  };

  return {
    secGrid,
    teaGrid,
    roomGrid,
    journal,
    assignRaw,
    assign,
    rollback,
    reset,
    fits,
    prefCost,
    regionCost,
    keysFor,
    totalCost,
    placeDelta,
    unplacedOf,
    missingPeriods,
    snapshot,
    load
  };
};
