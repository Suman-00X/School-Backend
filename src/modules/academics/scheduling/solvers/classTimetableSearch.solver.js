/* Class timetable solver, phase 3: the search. Greedy constructions with eject-and-place
   repair, the best one improved by simulated annealing, then a last rescue of what is left. */
import { R, FREE } from "./classTimetableModel.solver.js";

const NOISE = 0.5;
const REPAIR_BUDGET = 400;
const MAX_BLOCKERS = 3;

export const searchClassTimetable = (model, grid, { input, rand, attempts, timeLimitMs, startedAt }) => {
  const { P, S, joined, units, fixedUnits, nTea } = model;
  const {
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
  } = grid;

  /* The cheapest cell u fits in now, or -1 */
  const bestSlot = u => {
    let best = -1;
    let bestCost = Infinity;
    for (let s = 0; s < S; s++) {
      if (fits(u, s) !== R.OK) continue;
      const cost = placeDelta(u, s) + rand.next() * NOISE;
      if (cost < bestCost) {
        bestCost = cost;
        best = s;
      }
    }
    return best;
  };

  /* Place u by moving up to MAX_BLOCKERS placed classes out of its way (each re-placed, if
     need be the same way, `depth` levels down). Leaves the grid unchanged on failure. */
  let repairBudget = 0;
  const ejectAndPlace = (u, depth, chain) => {
    const candidates = [];
    for (let s = 0; s < S; s++) {
      const p = s % P;
      if (p + u.len > P || (u.len === 2 && !joined[p])) continue;
      const blockers = new Set();
      let open = true;
      for (let k = 0; k < u.len && open; k++) {
        const cells = [secGrid[u.sec * S + s + k]];
        if (u.teacher >= 0) cells.push(teaGrid[u.teacher * S + s + k]);
        if (u.room >= 0) cells.push(roomGrid[u.room * S + s + k]);
        for (const cell of cells) {
          if (cell === FREE) continue;
          if (cell < 0 || units[cell].fixed || chain.has(cell)) open = false;
          else blockers.add(cell);
        }
      }
      if (open && blockers.size <= MAX_BLOCKERS) candidates.push({ s, blockers: [...blockers], tie: rand.next() });
    }
    candidates.sort((a, b) => a.blockers.length - b.blockers.length || a.tie - b.tie);

    for (const { s, blockers } of candidates.slice(0, 12)) {
      if (repairBudget-- <= 0) return false;
      const mark = journal.length;
      for (const b of blockers) assign(units[b], -1);
      if (fits(u, s) !== R.OK) {
        rollback(mark);
        continue;
      }
      assign(u, s);
      const next = new Set(chain).add(u.idx);
      let ok = true;
      for (const b of blockers) {
        const unit = units[b];
        const best = bestSlot(unit);
        if (best >= 0) assign(unit, best);
        else if (!(depth > 0 && ejectAndPlace(unit, depth - 1, next))) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
      rollback(mark);
    }
    return false;
  };

  const outOfTime = () => Date.now() - startedAt > timeLimitMs;
  let timedOut = false;

  /* How many cells each class could take on the empty grid: the fewest go first */
  reset();
  const options = units.map(u => {
    if (u.fixed) return 0;
    let n = 0;
    for (let s = 0; s < S; s++) if (fits(u, s) === R.OK) n++;
    return n;
  });
  const teacherDemand = new Int32Array(nTea);
  for (const u of units) if (u.teacher >= 0) teacherDemand[u.teacher] += u.len;

  const construct = () => {
    reset();
    const order = rand
      .shuffle(units.filter(u => !u.fixed))
      .sort(
        (a, b) =>
          b.len - a.len ||
          options[a.idx] - options[b.idx] ||
          (b.teacher >= 0 ? teacherDemand[b.teacher] : 0) - (a.teacher >= 0 ? teacherDemand[a.teacher] : 0)
      );
    for (const u of order) {
      const best = bestSlot(u);
      if (best >= 0) assignRaw(u, best);
      else {
        repairBudget = REPAIR_BUDGET;
        ejectAndPlace(u, 2, new Set());
      }
      journal.length = 0;
    }
  };

  const rescue = budget => {
    for (const u of rand.shuffle(unplacedOf())) {
      if (outOfTime()) break;
      repairBudget = budget;
      ejectAndPlace(u, 3, new Set());
      journal.length = 0;
    }
  };

  /* ---------- search ---------- */
  let best = null;
  let attemptsRun = 0;
  for (let a = 0; a < Math.max(1, attempts); a++) {
    if (a > 0 && outOfTime()) {
      timedOut = true;
      break;
    }
    construct();
    rescue(REPAIR_BUDGET);
    attemptsRun++;
    const missing = missingPeriods();
    const cost = totalCost();
    if (!best || missing < best.missing || (missing === best.missing && cost < best.cost)) {
      best = { missing, cost, slots: snapshot() };
    }
    if (missing === 0 && units.length === fixedUnits.length) break;
  }

  load(best.slots);
  const movable = units.filter(u => !u.fixed);
  const iterations = input.improveIterations ?? Math.min(200_000, 40 * movable.length + 2_000);
  let current = best.cost;
  const T0 = 3;
  const T1 = 0.05;
  let it = 0;
  for (; it < iterations && movable.length; it++) {
    if ((it & 255) === 0 && outOfTime()) {
      timedOut = true;
      break;
    }
    const u = movable[rand.below(movable.length)];
    if (u.slot < 0) continue;
    const temperature = T0 * (T1 / T0) ** (it / iterations);
    const mark = journal.length;
    const from = u.slot;
    let before;
    let after;

    if (rand.next() < 0.5) {
      /* move u to another cell of its section */
      const to = rand.below(S);
      if (to === from) continue;
      const [secKeys, teaKeys] = keysFor([u], [from, to]);
      before = regionCost(secKeys, teaKeys) + prefCost(u, from);
      assign(u, -1);
      if (fits(u, to) !== R.OK) {
        rollback(mark);
        continue;
      }
      assign(u, to);
      after = regionCost(secKeys, teaKeys) + prefCost(u, to);
    } else {
      /* swap u with another class of its section of the same length */
      const cell = secGrid[u.sec * S + rand.below(S)];
      if (cell < 0 || cell === u.idx) continue;
      const v = units[cell];
      if (v.fixed || v.len !== u.len) continue;
      const to = v.slot;
      const [secKeys, teaKeys] = keysFor([u, v], [from, to]);
      before = regionCost(secKeys, teaKeys) + prefCost(u, from) + prefCost(v, to);
      assign(u, -1);
      assign(v, -1);
      if (fits(u, to) !== R.OK) {
        rollback(mark);
        continue;
      }
      assign(u, to);
      if (fits(v, from) !== R.OK) {
        rollback(mark);
        continue;
      }
      assign(v, from);
      after = regionCost(secKeys, teaKeys) + prefCost(u, to) + prefCost(v, from);
    }

    const delta = after - before;
    if (delta <= 0 || rand.next() < Math.exp(-delta / temperature)) {
      current += delta;
      journal.length = 0;
      if (current < best.cost - 1e-9) best = { missing: best.missing, cost: current, slots: snapshot() };
    } else rollback(mark);
  }

  load(best.slots);
  if (best.missing > 0) {
    rescue(REPAIR_BUDGET * 5);
    const missing = missingPeriods();
    if (missing < best.missing) best = { missing, cost: totalCost(), slots: snapshot() };
    load(best.slots);
  }

  return { best, movable, it, attemptsRun, timedOut };
};
