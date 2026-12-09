/* npm run test:e2e [-- --suite <id|number>[,...] ...] [--trace-deps] [other node --test flags]

   Runs test/e2e.test.js like `npm test`, limited to the chosen suites and the suites they
   require (test/suites/index.js, test/helpers/suite-plan.js):

     npm run test:e2e -- --suite 55-fee-billing
     npm run test:e2e -- --suite 55 --suite 61
     SUITES=55,61 npm run test:e2e
     npm run test:e2e -- --trace-deps        full run that checks the declared requires
     npm run test:e2e -- --today 2027-04-15  as if today were that day (test/helpers/clock.js)
     npm run test:e2e -- --route-coverage    then list the routes no test got a 2xx from
     npm run test:e2e -- --parallel 4        every suite, in 4 processes (below) */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parallelGroups, planSuites } from "./helpers/suite-plan.js";

const suites = process.env.SUITES ? [process.env.SUITES] : [];
const env = { ...process.env };
const passThrough = [];
let parallel = 0;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--suite" || arg === "--suites") suites.push(args[++i] ?? "");
  else if (arg.startsWith("--suite=") || arg.startsWith("--suites=")) suites.push(arg.split("=")[1]);
  else if (arg === "--trace-deps") env.TRACE_SUITE_DEPS = "1";
  else if (arg === "--route-coverage")
    env.ROUTE_COVERAGE = path.join(os.tmpdir(), `school-route-coverage-${process.pid}.json`);
  else if (arg === "--parallel") parallel = Number(args[++i]);
  else if (arg.startsWith("--parallel=")) parallel = Number(arg.split("=")[1]);
  else if (arg === "--today") env.TEST_TODAY = args[++i] ?? "";
  else if (arg.startsWith("--today=")) env.TEST_TODAY = arg.split("=")[1];
  else passThrough.push(arg);
}
if (suites.length) env.SUITES = suites.join(",");
else delete env.SUITES;

/* Fail fast on an unknown suite name, before the databases start */
try {
  planSuites(env.SUITES);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e.test.js");
const nodeArgs = ["--test", "--test-reporter=spec", "--test-timeout=600000", ...passThrough, entry];

/* --parallel N (AUD-091): the suites that share `world` stay one chain in one process; the
   suites that need nothing from another suite run in N-1 more processes, each with its own
   in-memory databases, API and Redis. Each process writes its log to a file; a process that
   failed has its failures printed at the end. Response contracts (97) are checked in every
   process. */
if (parallel) {
  if (!Number.isInteger(parallel) || parallel < 2 || env.SUITES || env.ROUTE_COVERAGE || env.TRACE_SUITE_DEPS) {
    console.error(
      "--parallel takes a number of processes (2 or more) and runs every suite: no --suite, --trace-deps or --route-coverage"
    );
    process.exit(2);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "school-e2e-"));
  const groups = parallelGroups(parallel);
  const started = Date.now();
  const results = await Promise.all(
    groups.map(
      (group, i) =>
        new Promise(resolve => {
          const file = path.join(dir, `process-${i + 1}.log`);
          const out = fs.openSync(file, "w");
          const run = spawn(process.execPath, nodeArgs, {
            stdio: ["ignore", out, out],
            env: { ...env, SUITES: group.join(",") }
          });
          run.on("exit", (code, signal) => {
            fs.closeSync(out);
            resolve({ group, file, code: signal ? 1 : (code ?? 1) });
          });
        })
    )
  );
  let failed = false;
  for (const [i, { group, file, code }] of results.entries()) {
    const log = fs.readFileSync(file, "utf8");
    const count = name => log.match(new RegExp(`^ℹ ${name} (\\d+)$`, "m"))?.[1] ?? "?";
    console.log(
      `${code ? "FAIL" : "ok  "} process ${i + 1}: ${count("pass")} passed, ${count("fail")} failed, ` +
        `${count("skipped")} skipped, ${count("cancelled")} cancelled (${group.length} suites` +
        `${i === 0 ? ", the shared chain" : `: ${group.join(", ")}`}) - ${file}`
    );
    if (code) {
      failed = true;
      const at = log.indexOf("✖ failing tests:");
      console.log(at >= 0 ? log.slice(at, at + 20_000) : log.slice(-5_000));
    }
  }
  console.log(`${groups.length} processes, ${Math.round((Date.now() - started) / 1000)} s`);
  process.exit(failed ? 1 : 0);
}

const child = spawn(process.execPath, nodeArgs, { stdio: "inherit", env });
child.on("exit", (code, signal) => {
  if (env.ROUTE_COVERAGE) {
    const report = spawnSync(
      process.execPath,
      [path.join(path.dirname(entry), "helpers/route-coverage.js"), env.ROUTE_COVERAGE],
      { stdio: "inherit" }
    );
    if (report.status && !code) code = report.status;
  }
  process.exit(signal ? 1 : (code ?? 1));
});
