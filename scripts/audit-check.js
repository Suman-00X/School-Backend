/* Blocking dependency audit for CI (AUD-003): `npm audit`, with a reviewed allowlist.

     node scripts/audit-check.js                 # every dependency, high and critical advisories
     node scripts/audit-check.js --level critical --omit dev

   Fails (exit 1) when an advisory at or above the level is not in audit-allowlist.json, when
   an allowlist entry has expired (an exception is re-decided, never forgotten), or when npm
   audit itself cannot answer. An entry no advisory needs any more is reported, so the list
   shrinks. Entry format (audit-allowlist.json):
     { "id": "GHSA-xxxx-xxxx-xxxx", "package": "name", "reason": "why it cannot be fixed yet
       and why it is not reachable", "expires": "YYYY-MM-DD" }
   The same script is in both repositories. */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    level: { type: "string", default: "high" },
    omit: { type: "string" },
    allowlist: { type: "string", default: "audit-allowlist.json" }
  }
});
const LEVELS = ["info", "low", "moderate", "high", "critical"];
const minimum = LEVELS.indexOf(args.level);
if (minimum < 0) throw new Error(`--level must be one of ${LEVELS.join(", ")}`);

const allowlistFile = path.resolve(args.allowlist);
const allowlist = fs.existsSync(allowlistFile) ? JSON.parse(fs.readFileSync(allowlistFile, "utf8")).advisories : [];
const today = new Date().toISOString().slice(0, 10);

/* npm audit exits 1 when it finds anything: the JSON is what counts */
const report = await new Promise(resolve =>
  execFile(
    "npm",
    ["audit", "--json", ...(args.omit ? [`--omit=${args.omit}`] : [])],
    { maxBuffer: 64 * 1024 * 1024 },
    (error, stdout) => resolve(stdout)
  )
);
let parsed;
try {
  parsed = JSON.parse(report);
} catch {
  console.error(`npm audit gave no report:\n${report.slice(0, 2000)}`);
  process.exit(1);
}
if (parsed.error) {
  console.error(`npm audit failed: ${parsed.error.summary ?? JSON.stringify(parsed.error)}`);
  process.exit(1);
}

/* One entry per advisory (an advisory reaches the report through every package it affects) */
const advisories = new Map();
for (const vulnerability of Object.values(parsed.vulnerabilities ?? {})) {
  for (const via of vulnerability.via) {
    if (typeof via !== "object" || LEVELS.indexOf(via.severity) < minimum) continue;
    const id = /GHSA-[\w-]+/.exec(via.url ?? "")?.[0] ?? String(via.source);
    advisories.set(id, { id, package: via.name, severity: via.severity, title: via.title, range: via.range });
  }
}

const problems = [];
for (const advisory of advisories.values()) {
  const entry = allowlist.find(item => item.id === advisory.id);
  const line = `${advisory.severity} ${advisory.id} ${advisory.package} ${advisory.range}: ${advisory.title}`;
  if (!entry) problems.push(`not allowed: ${line}`);
  else if (!(entry.expires >= today)) problems.push(`allowlist entry expired on ${entry.expires}: ${line}`);
  else console.log(`allowed until ${entry.expires}: ${line} (${entry.reason})`);
}
for (const entry of allowlist) {
  if (!advisories.has(entry.id))
    console.log(`allowlist entry no longer needed, remove it: ${entry.id} ${entry.package}`);
}

const counts = parsed.metadata?.vulnerabilities ?? {};
console.log(
  `npm audit: ${LEVELS.map(level => `${counts[level] ?? 0} ${level}`).join(", ")}; ${advisories.size} advisory(ies) at ${args.level} or above, ${problems.length} not allowed`
);
if (problems.length) {
  console.error(
    `\n${problems.join("\n")}\n\nUpdate the dependency (npm audit fix, or a newer version), or, if that is impossible, add a reviewed entry with an expiry to ${args.allowlist}.`
  );
  process.exit(1);
}
