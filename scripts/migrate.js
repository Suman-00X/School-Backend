/* Applies pending migrations: the platform database (school registry), then every school's
   own database. Safe to run on every deploy; applied migrations are skipped.

     npm run db:migrate                                # platform, then every school; stops at the first failure
     npm run db:migrate -- --continue-on-error         # try every school, report all failures
     npm run db:migrate -- --only GVS,SVS              # these schools (e.g. a canary first)
     npm run db:migrate -- --concurrency 4             # schools in parallel batches
     npm run db:migrate -- --status [--json]           # each database's schema version; changes nothing

   Each database: one transaction under an advisory lock, statements bounded by
   MIGRATION_LOCK_TIMEOUT / MIGRATION_STATEMENT_TIMEOUT, and a migration older than the
   newest applied one but never applied fails the run instead of being skipped
   (src/common/tenancy/migrator.js). One fleet run at a time. Exit code 1 when anything
   failed (or, with --status, when a database is behind or inconsistent). The API refuses a
   school whose database is behind (TENANT_SCHEMA_CHECK). Uses POSTGRES_ADMIN_URL. Refuses a
   platform database whose environment marker is not APP_ENV (scripts/db-environment.js). */
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    "continue-on-error": { type: "boolean", default: false },
    only: { type: "string", default: "" },
    concurrency: { type: "string", default: "1" },
    status: { type: "boolean", default: false },
    json: { type: "boolean", default: false }
  }
});

const { default: env } = await import("../src/common/config/env.config.js");
const { assertWritableEnvironment } = await import("./lib/backup/common.js");
const { closePostgres, initPostgres } = await import("../src/common/database/postgres.js");
const { listTenantRecords } = await import("../src/common/tenancy/context.js");
const { platformAdminUrl, schoolAdminUrl } = await import("../src/common/tenancy/adminUrls.js");
const { databaseStatus, PLATFORM_MIGRATIONS, TENANT_MIGRATIONS, expectedVersion } =
  await import("../src/common/tenancy/migrator.js");
const { migrateAllTenants, migratePlatformDatabase } = await import("../src/common/tenancy/provisioning.js");
const schema = await import("../src/database.schema.js");

const only = args.only
  .split(",")
  .map(code => code.trim().toUpperCase())
  .filter(Boolean);
const print = (rows, columns) => {
  if (args.json) return console.log(JSON.stringify(rows, null, 2));
  for (const row of rows) console.log(columns.map(column => row[column] ?? "").join("\t"));
};

const status = async () => {
  const expected = expectedVersion(TENANT_MIGRATIONS);
  const rows = [{ name: "platform", ...(await databaseStatus(platformAdminUrl(), PLATFORM_MIGRATIONS)) }];
  for (const record of await listTenantRecords()) {
    if (only.length && !only.includes(record.code)) continue;
    try {
      rows.push({ name: record.code, ...(await databaseStatus(schoolAdminUrl(record), TENANT_MIGRATIONS)) });
    } catch (error) {
      rows.push({ name: record.code, state: "unreachable", problems: [error.message] });
    }
  }
  for (const row of rows) {
    row.detail = [
      row.pending?.length ? `${row.pending.length} pending: ${row.pending.join(", ")}` : "",
      ...(row.problems ?? []),
      ...(row.warnings ?? [])
    ]
      .filter(Boolean)
      .join("; ");
  }
  if (!args.json) console.log(`Code expects ${expected.tag} (${expected.count} school migrations)`);
  print(rows, ["name", "state", "version", "detail"]);
  if (rows.some(row => row.state !== "current" && row.state !== "ahead")) process.exitCode = 1;
};

const migrate = async () => {
  /* Never development migrations into the production database, or the reverse (AUD-018) */
  await assertWritableEnvironment(platformAdminUrl(), env.appEnv, "migrate");
  const platform = await migratePlatformDatabase();
  console.log(`Platform database migrated${platform.applied.length ? ` (${platform.applied.join(", ")})` : ""}`);
  const results = await migrateAllTenants({
    continueOnError: args["continue-on-error"],
    only,
    concurrency: Math.max(1, Number(args.concurrency) || 1)
  });
  for (const result of results) {
    result.detail =
      result.status === "failed"
        ? result.error
        : result.status === "migrated"
          ? `${result.before ?? "empty"} -> ${result.after} (${result.applied.length}) in ${result.durationMs} ms`
          : result.status === "up-to-date"
            ? result.after
            : "stopped before this school (an earlier school failed; fix it, or use --continue-on-error)";
  }
  print(results, ["code", "status", "detail"]);
  const ok = results.filter(result => result.status === "migrated" || result.status === "up-to-date").length;
  if (!args.json) console.log(`${ok} of ${results.length} school database(s) migrated`);
  if (ok !== results.length) process.exitCode = 1;
};

initPostgres(schema);
try {
  await (args.status ? status() : migrate());
} catch (error) {
  console.error(`Migration failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await closePostgres();
}
