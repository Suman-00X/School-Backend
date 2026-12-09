import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { suites } from "../suites/index.js";

/* Which e2e suites a run imports, and the check that their `requires` are complete.

   SUITES=55-fee-billing (or `npm run test:e2e -- --suite 55-fee-billing`) runs that suite
   and, before it, every suite it requires (transitively), in the order of test/suites/index.js.
   A token matches a suite id exactly or by its number: "55" -> 55-fee-billing, "42" -> every
   42-* suite. Several tokens: SUITES=55,61 or --suite 55 --suite 61. Unset: every suite. */

const byId = new Map(suites.map(suite => [suite.id, suite]));

const matching = token => {
  if (byId.has(token)) return [token];
  const found = suites.filter(suite => suite.id.startsWith(`${token}-`)).map(suite => suite.id);
  if (!found.length) throw new Error(`No e2e suite matches "${token}". Suites: ${suites.map(s => s.id).join(", ")}`);
  return found;
};

/* -> [{ id, requires, selected }] in run order */
export const planSuites = (selection = process.env.SUITES) => {
  const tokens = (selection ?? "")
    .split(/[\s,]+/)
    .map(token => token.replace(/\.suite\.js$/, "").trim())
    .filter(Boolean);
  if (!tokens.length) return suites.map(suite => ({ ...suite, selected: true }));

  const selected = new Set(tokens.flatMap(matching));
  const included = new Set();
  const visit = (id, chain) => {
    if (chain.includes(id)) throw new Error(`e2e suites require each other in a cycle: ${[...chain, id].join(" -> ")}`);
    if (included.has(id)) return;
    const suite = byId.get(id);
    if (!suite) throw new Error(`${chain.at(-1)} requires unknown suite ${id}`);
    for (const required of suite.requires ?? []) visit(required, [...chain, id]);
    included.add(id);
  };
  for (const id of selected) visit(id, []);
  return suites.filter(suite => included.has(suite.id)).map(suite => ({ ...suite, selected: selected.has(suite.id) }));
};

/* Every suite a suite needs, directly or through the suites it requires */
export const requiredClosure = id => {
  const closure = new Set();
  const visit = current => {
    for (const required of byId.get(current)?.requires ?? []) {
      if (closure.has(required)) continue;
      closure.add(required);
      visit(required);
    }
  };
  visit(id);
  return closure;
};

/* ---------- dependency tracing (TRACE_SUITE_DEPS=1, or test:e2e --trace-deps) ----------

   `world` and `h.tokens` (test/helpers/harness.js) are the state suites hand to later ones.
   When tracing, they are proxies that note which suite last wrote each key and which suites
   read a key another suite wrote. At the end of a full run the result is compared with the
   declared `requires`: a suite reading a value from a suite outside its requirements is
   listed (and the run fails), so the declarations stay true as suites change. */
export const tracing = process.env.TRACE_SUITE_DEPS === "1";

const SUITE_FRAME = /test\/suites\/([^/]+)\.suite\.js/;
const writers = new Map(); /* "world.c1" -> suite id that last wrote it */
const reads = new Map(); /* reader suite id -> Map(writer suite id -> Set(keys)) */
const supplied = new Map(); /* suite id -> Set(keys) a fixture made sure of for it */

const callingSuite = () => {
  const stack = new Error().stack ?? "";
  return stack.match(SUITE_FRAME)?.[1] ?? null;
};

export const traceState = (target, name) => {
  if (!tracing) return target;
  Error.stackTraceLimit = Math.max(Error.stackTraceLimit, 50);
  return new Proxy(target, {
    get(object, key, receiver) {
      if (typeof key === "string" && Object.hasOwn(object, key)) {
        const writer = writers.get(`${name}.${key}`);
        const reader = callingSuite();
        if (writer && reader && writer !== reader && !supplied.get(reader)?.has(`${name}.${key}`)) {
          const fromWriter = reads.get(reader) ?? new Map();
          reads.set(reader, fromWriter);
          const keys = fromWriter.get(writer) ?? new Set();
          fromWriter.set(writer, keys);
          keys.add(`${name}.${key}`);
        }
      }
      return Reflect.get(object, key, receiver);
    },
    set(object, key, value, receiver) {
      if (typeof key === "string") {
        const writer = callingSuite();
        if (writer) writers.set(`${name}.${key}`, writer);
      }
      return Reflect.set(object, key, value, receiver);
    }
  });
};

/* A fixture (test/helpers/fixtures.js) made sure of `world`/`h.tokens` keys for the calling
   suite: whoever wrote them first, the suite does not depend on that suite for them */
export const supplyToSuite = keys => {
  if (!tracing) return;
  const suite = callingSuite();
  if (!suite) return;
  const set = supplied.get(suite) ?? new Set();
  supplied.set(suite, set);
  for (const key of keys) set.add(key);
};

/* -> list of problems (empty when every traced dependency is declared); writes the full
   trace to a JSON file in the temp directory */
export const checkTracedDependencies = () => {
  const problems = [];
  const report = {};
  for (const [reader, fromWriters] of reads) {
    const closure = requiredClosure(reader);
    report[reader] = {};
    for (const [writer, keys] of fromWriters) {
      report[reader][writer] = [...keys].sort();
      if (!closure.has(writer))
        problems.push(`${reader} reads ${[...keys].sort().join(", ")} from ${writer}, which it does not require`);
    }
  }
  const file = path.join(os.tmpdir(), "school-suite-deps.json");
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  return { problems, file };
};

/* ---------- parallel processes (npm run test:e2e -- --parallel N, AUD-091) ----------

   -> N lists of suite ids, one per process. The first is the shared chain: every suite that
   requires another or is required by one, in run order. The suites that need nothing from
   another suite are spread over the other N-1, kept together where they share something
   costly or global: the seeded third school (60-63, built once per process) and one Redis
   (43, 44: TEST_REDIS_URL may be the same server for every process). Every list ends with the
   response-contract check (97), which covers the answers of its own process. */
const CONTRACT = "97-response-contract";
const TOGETHER = [
  { ids: ["60-expected-access", "61-cross-family", "62-cross-school", "63-teacher-scope"], weight: 6 },
  { ids: ["43-jobs-bullmq", "44-shared-state"], weight: 2 }
];

export const parallelGroups = processes => {
  const required = new Set(suites.flatMap(suite => suite.requires ?? []));
  const independent = suites
    .filter(suite => !suite.requires?.length && !required.has(suite.id) && suite.id !== CONTRACT)
    .map(suite => suite.id);
  const chain = suites.map(suite => suite.id).filter(id => !independent.includes(id));
  const units = [
    ...TOGETHER.map(unit => ({ ...unit, ids: unit.ids.filter(id => independent.includes(id)) })),
    ...independent.filter(id => !TOGETHER.some(unit => unit.ids.includes(id))).map(id => ({ ids: [id], weight: 1 }))
  ].filter(unit => unit.ids.length);
  const buckets = Array.from({ length: Math.max(1, processes - 1) }, () => ({ ids: [], weight: 0 }));
  for (const unit of units.sort((a, b) => b.weight - a.weight)) {
    const lightest = buckets.reduce((min, bucket) => (bucket.weight < min.weight ? bucket : min));
    lightest.ids.push(...unit.ids);
    lightest.weight += unit.weight;
  }
  const order = new Map(suites.map((suite, i) => [suite.id, i]));
  const sorted = ids => [...ids].sort((a, b) => order.get(a) - order.get(b));
  return [chain, ...buckets.filter(bucket => bucket.ids.length).map(bucket => [...sorted(bucket.ids), CONTRACT])];
};
