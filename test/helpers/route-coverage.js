/* Which routes no test ever got a success (2xx/3xx) from (AUD-093).

     npm run test:e2e -- --route-coverage                 a full run, then this report
     node test/helpers/route-coverage.js <recorded.json>  the report of an earlier run

   The run records every answer's route template and status (ROUTE_COVERAGE, see
   test/helpers/harness.js); the live route table comes from route-manifest.js. Routes listed
   in KNOWN (below) are reported apart: they are checked elsewhere (stand-in servers, child
   processes) or cannot succeed in a test. Exits 0: the list is for reading, not a gate. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const recorded = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const manifest = JSON.parse(
  execFileSync(process.execPath, [path.join(import.meta.dirname, "route-manifest.js")], {
    env: { ...process.env, DOTENV_PATH: "/dev/null" },
    maxBuffer: 64 * 1024 * 1024
  })
);
const routes = manifest.routes ?? manifest;

const succeeded = key => Object.keys(recorded[key] ?? {}).some(status => status >= 200 && status < 400);
const missing = routes.filter(route => !succeeded(`${route.method} ${route.path}`));
const writes = missing.filter(route => route.method !== "GET");

const line = route => {
  const statuses = recorded[`${route.method} ${route.path}`];
  const seen = statuses ? Object.keys(statuses).join("/") : "never called";
  return `  ${route.method.padEnd(6)} ${route.path}  (${seen})`;
};
console.log(
  `\nRoute coverage: ${routes.length - missing.length} of ${routes.length} routes answered a success in a test`
);
console.log(`Never a success, writes first (${writes.length} writes, ${missing.length - writes.length} reads):`);
for (const route of [...writes, ...missing.filter(r => r.method === "GET")]) console.log(line(route));
