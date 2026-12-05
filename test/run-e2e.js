/* npm run test:e2e [-- --suite <id|number>[,...] ...] [--trace-deps] [other node --test flags]

   Runs test/e2e.test.js like `npm test`, limited to the chosen suites and the suites they
   require (test/suites/index.js, test/helpers/suite-plan.js):

     npm run test:e2e -- --suite 55-fee-billing
     npm run test:e2e -- --suite 55 --suite 61
     SUITES=55,61 npm run test:e2e
     npm run test:e2e -- --trace-deps        full run that checks the declared requires */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planSuites } from "./helpers/suite-plan.js";

const suites = process.env.SUITES ? [process.env.SUITES] : [];
const env = { ...process.env };
const passThrough = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--suite" || arg === "--suites") suites.push(args[++i] ?? "");
  else if (arg.startsWith("--suite=") || arg.startsWith("--suites=")) suites.push(arg.split("=")[1]);
  else if (arg === "--trace-deps") env.TRACE_SUITE_DEPS = "1";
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
const child = spawn(
  process.execPath,
  ["--test", "--test-reporter=spec", "--test-timeout=600000", ...passThrough, entry],
  { stdio: "inherit", env }
);
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
