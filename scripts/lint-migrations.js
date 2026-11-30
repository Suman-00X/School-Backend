/* Migration safety linter (CI): new migrations must be safe to run on schools that already
   hold data while the previous release is still serving (expand/contract,
   docs/OPERATIONS.md › Migrations).

     node scripts/lint-migrations.js                 # migrations/ and migrations-platform/
     node scripts/lint-migrations.js --folder <dir>  # one folder (tests)

   Every folder: the journal's timestamps strictly increase (a migration generated on a
   branch before one already merged would be skipped by drizzle on databases that have the
   newer one), every journal entry has its .sql file and every .sql file is in the journal,
   and the migrations in the baseline were not edited (checksums).

   NEW migrations (not in scripts/lint-migrations.baseline.json) are refused when they:
     drop-table            DROP TABLE
     drop-column           ALTER TABLE … DROP COLUMN
     alter-column-type     ALTER COLUMN … TYPE (rewrites the table under an exclusive lock)
     rename                RENAME COLUMN / RENAME TO (the previous release still uses the old name)
     not-null-no-default   ADD COLUMN … NOT NULL without DEFAULT on an existing table
     set-not-null          ALTER COLUMN … SET NOT NULL on an existing table (full scan, exclusive lock)
     validating-constraint ADD CONSTRAINT … FOREIGN KEY / CHECK on an existing table without NOT VALID
     index-not-concurrent  CREATE INDEX on an existing table without CONCURRENTLY
     disable-trigger       ALTER TABLE … DISABLE TRIGGER (switches guards off)
     lock-timeout          changes existing tables without SET LOCAL lock_timeout in the file
   Tables created in the same file are exempt (they are empty). A deliberate exception is
   written in the file, with a reason, and shows up in review:
     -- migration-lint: allow drop-column -- contract step of 0061, the column is unused since release 2026.12
   CREATE INDEX CONCURRENTLY cannot run inside the migrator's transaction: build a large
   index by hand before the release (CREATE INDEX CONCURRENTLY IF NOT EXISTS …), and let the
   migration say CREATE INDEX IF NOT EXISTS with `allow index-not-concurrent -- prebuilt`. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const ROOT = path.resolve(import.meta.dirname, "..");
const BASELINE = path.join(ROOT, "scripts", "lint-migrations.baseline.json");

const { values: args } = parseArgs({
  options: {
    folder: { type: "string", multiple: true },
    baseline: { type: "string" },
    "write-baseline": { type: "boolean", default: false }
  }
});
const folders = args.folder?.map(folder => path.resolve(folder)) ?? [
  path.join(ROOT, "migrations"),
  path.join(ROOT, "migrations-platform")
];
const baselinePath = args.baseline ? path.resolve(args.baseline) : BASELINE;

const sha256 = text => createHash("sha256").update(text).digest("hex");
const ident = '"?([A-Za-z0-9_]+)"?';
const qualified = `(?:${ident}\\.)?${ident}`;

/* Statements without comments (a comment can carry an allow directive) */
const statementsOf = sql =>
  sql
    .split("--> statement-breakpoint")
    .flatMap(chunk => chunk.split(/;\s*(?:\n|$)/))
    .map(statement => statement.replace(/--[^\n]*/g, "").trim())
    .filter(Boolean);

const allowedIn = sql => {
  const allowed = new Set();
  for (const match of sql.matchAll(/--\s*migration-lint:\s*allow\s+([a-z-,\s]+?)\s+--\s*(\S.*)$/gm)) {
    for (const rule of match[1].split(/[,\s]+/).filter(Boolean)) allowed.add(rule);
  }
  return allowed;
};

const lintSql = sql => {
  const statements = statementsOf(sql);
  const created = new Set();
  for (const statement of statements) {
    const match = new RegExp(`^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${qualified}`, "i").exec(statement);
    if (match) created.add(match[2].toLowerCase());
  }
  const existing = table => table && !created.has(table.toLowerCase());
  const findings = [];
  const add = (rule, statement) => findings.push({ rule, statement: statement.replace(/\s+/g, " ").slice(0, 140) });
  let touchesExisting = false;

  for (const statement of statements) {
    const alter = new RegExp(`^ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:IF\\s+EXISTS\\s+)?${qualified}`, "i").exec(statement);
    const alterTable = alter?.[2];
    if (/^DROP\s+TABLE\b/i.test(statement)) {
      add("drop-table", statement);
      touchesExisting = true;
    }
    if (alter && existing(alterTable)) {
      touchesExisting = true;
      if (/\bDROP\s+COLUMN\b/i.test(statement)) add("drop-column", statement);
      if (/\bALTER\s+COLUMN\s+\S+\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(statement)) add("alter-column-type", statement);
      if (/\bRENAME\b/i.test(statement)) add("rename", statement);
      if (/\bSET\s+NOT\s+NULL\b/i.test(statement)) add("set-not-null", statement);
      if (/\bDISABLE\s+TRIGGER\b/i.test(statement)) add("disable-trigger", statement);
      for (const column of statement.split(/\bADD\s+COLUMN\b/i).slice(1)) {
        const definition = column.split(/,\s*(?:ADD|ALTER|DROP)\b/i)[0];
        if (/\bNOT\s+NULL\b/i.test(definition) && !/\bDEFAULT\b/i.test(definition))
          add("not-null-no-default", statement);
      }
      if (
        /\bADD\s+CONSTRAINT\b.*\b(?:FOREIGN\s+KEY|CHECK)\b/is.test(statement) &&
        !/\bNOT\s+VALID\b/i.test(statement)
      ) {
        add("validating-constraint", statement);
      }
    } else if (alter && /\bDISABLE\s+TRIGGER\b/i.test(statement)) add("disable-trigger", statement);
    const index = new RegExp(
      `^CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(CONCURRENTLY\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:${ident}\\s+)?ON\\s+(?:ONLY\\s+)?${qualified}`,
      "i"
    ).exec(statement);
    if (index && existing(index[4])) {
      touchesExisting = true;
      if (!index[1]) add("index-not-concurrent", statement);
    }
    const trigger = new RegExp(`^CREATE\\s+(?:OR\\s+REPLACE\\s+)?TRIGGER\\b[\\s\\S]*?\\bON\\s+${qualified}`, "i").exec(
      statement
    );
    if (trigger && existing(trigger[2])) touchesExisting = true;
    if (/^(?:LOCK\s+TABLE|UPDATE|DELETE\s+FROM|DROP\s+(?:INDEX|TRIGGER|TYPE|SEQUENCE))\b/i.test(statement))
      touchesExisting = true;
  }
  if (touchesExisting && !/\bSET\s+(?:LOCAL\s+)?lock_timeout\b/i.test(sql)) {
    add("lock-timeout", "this migration changes existing tables: start it with SET LOCAL lock_timeout = '5s';");
  }
  const allowed = allowedIn(sql);
  return findings.filter(finding => !allowed.has(finding.rule));
};

const readFolder = folder => {
  const journal = JSON.parse(fs.readFileSync(path.join(folder, "meta", "_journal.json"), "utf8"));
  const files = fs.readdirSync(folder).filter(name => name.endsWith(".sql"));
  return { journal, files };
};

const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, "utf8")) : {};

if (args["write-baseline"]) {
  const next = {};
  for (const folder of folders) {
    const { journal } = readFolder(folder);
    next[path.basename(folder)] = Object.fromEntries(
      journal.entries.map(entry => [entry.tag, sha256(fs.readFileSync(path.join(folder, `${entry.tag}.sql`), "utf8"))])
    );
  }
  fs.writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`Baseline written: ${baselinePath}`);
  process.exit(0);
}

const problems = [];
let checked = 0;
for (const folder of folders) {
  const name = path.basename(folder);
  const known = baseline[name] ?? {};
  const { journal, files } = readFolder(folder);
  const tags = new Set(journal.entries.map(entry => entry.tag));
  for (const file of files)
    if (!tags.has(file.replace(/\.sql$/, ""))) problems.push(`${name}/${file}: not in meta/_journal.json`);
  journal.entries.forEach((entry, i) => {
    const previous = journal.entries[i - 1];
    if (previous && !(entry.when > previous.when)) {
      problems.push(
        `${name}/${entry.tag}: its timestamp is not newer than ${previous.tag}'s; regenerate it on top of the current migrations (drizzle would skip it where ${previous.tag} is applied)`
      );
    }
    const file = path.join(folder, `${entry.tag}.sql`);
    if (!fs.existsSync(file))
      return problems.push(`${name}/${entry.tag}: the journal lists it but the .sql file is missing`);
    const sql = fs.readFileSync(file, "utf8");
    if (known[entry.tag]) {
      if (known[entry.tag] !== sha256(sql)) {
        problems.push(
          `${name}/${entry.tag}.sql: edited after release; never change an applied migration, add a new one`
        );
      }
      return;
    }
    checked += 1;
    for (const finding of lintSql(sql))
      problems.push(`${name}/${entry.tag}.sql [${finding.rule}] ${finding.statement}`);
  });
}

if (problems.length) {
  console.error(`Migration lint: ${problems.length} problem(s)\n  ${problems.join("\n  ")}`);
  console.error(
    "\nSee docs/OPERATIONS.md › Migrations (expand/contract). A deliberate exception: `-- migration-lint: allow <rule> -- <reason>` in the file."
  );
  process.exit(1);
}
console.log(`Migration lint: ${checked} new migration(s) checked, journals in order, baseline unchanged`);
