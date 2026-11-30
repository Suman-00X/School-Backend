import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import env from "../config/env.config.js";
import { grantRuntimeRole } from "./roles.js";

/* Applies a folder of drizzle-kit migrations to one database, with the safeguards the bare
   drizzle migrator lacks (docs/OPERATIONS.md › Migrations):
   - one transaction per database, holding a per-database advisory lock, so two migrators
     (two deploys, a deploy and a school creation) never interleave;
   - lock_timeout and statement_timeout for every statement, so a migration waiting behind a
     long request fails fast instead of queueing every query on that table;
   - a migration that is older than the newest applied one but was never applied fails the
     run (drizzle compares with the newest only and would skip it silently);
   - the history table and its format are drizzle's own (drizzle.__drizzle_migrations), so
     drizzle-kit and databases migrated before keep working.
   Uses one plain connection (works through a transaction-mode pooler too: nothing depends
   on session state outside the transaction). */

const ROOT = path.resolve(import.meta.dirname, "../../..");
export const TENANT_MIGRATIONS = path.join(ROOT, "migrations");
export const PLATFORM_MIGRATIONS = path.join(ROOT, "migrations-platform");

const BREAKPOINT = "--> statement-breakpoint";

export class MigrationError extends Error {}

/* The migrations of a folder, in journal order */
export const readMigrations = folder => {
  const journal = JSON.parse(fs.readFileSync(path.join(folder, "meta", "_journal.json"), "utf8"));
  return journal.entries.map(entry => {
    const sql = fs.readFileSync(path.join(folder, `${entry.tag}.sql`), "utf8");
    return {
      tag: entry.tag,
      when: Number(entry.when),
      hash: createHash("sha256").update(sql).digest("hex"),
      statements: sql.split(BREAKPOINT).filter(statement => statement.trim())
    };
  });
};

const cache = new Map();
/* The schema version the code expects: its newest migration */
export const expectedVersion = (folder = TENANT_MIGRATIONS) => {
  if (!cache.has(folder)) {
    const migrations = readMigrations(folder);
    const last = migrations.at(-1);
    cache.set(folder, { count: migrations.length, when: last?.when ?? 0, tag: last?.tag ?? null });
  }
  return cache.get(folder);
};

/* Compare a database's history with the folder: what is pending, and what is wrong */
export const compareHistory = (migrations, applied) => {
  const appliedByWhen = new Map(applied.map(row => [Number(row.created_at), row.hash]));
  const last = applied.reduce((max, row) => Math.max(max, Number(row.created_at)), 0);
  const known = new Set(migrations.map(migration => migration.when));
  const problems = [];
  for (let i = 1; i < migrations.length; i += 1) {
    if (migrations[i].when <= migrations[i - 1].when) {
      problems.push(`journal out of order: ${migrations[i].tag} is not newer than ${migrations[i - 1].tag}`);
    }
  }
  const skipped = migrations.filter(migration => migration.when <= last && !appliedByWhen.has(migration.when));
  for (const migration of skipped) {
    problems.push(
      `${migration.tag} was never applied but is older than the newest applied migration; ` +
        "regenerate it with a newer timestamp (drizzle would skip it silently)"
    );
  }
  const changed = migrations.filter(m => appliedByWhen.has(m.when) && appliedByWhen.get(m.when) !== m.hash);
  const unknown = applied.filter(row => !known.has(Number(row.created_at)));
  return {
    last,
    pending: migrations.filter(migration => migration.when > last),
    problems,
    warnings: [
      ...changed.map(m => `${m.tag} was edited after it was applied here (its checksum differs)`),
      ...unknown.map(row => `an applied migration (${row.created_at}) is not in this code: the database is ahead`)
    ]
  };
};

const tagOf = (migrations, when) =>
  migrations.find(migration => migration.when === when)?.tag ?? (when ? `${when}` : null);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/* Wait for the per-database lock inside the open transaction (released at COMMIT/ROLLBACK) */
const takeLock = async (client, name, waitSeconds) => {
  const deadline = Date.now() + waitSeconds * 1000;
  for (;;) {
    const { rows } = await client.query("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok", [name]);
    if (rows[0].ok) return;
    if (Date.now() >= deadline) {
      throw new MigrationError(`another migration run holds the lock on this database (waited ${waitSeconds} s)`);
    }
    await sleep(500);
  }
};

const HISTORY = `CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`;

/* Read a database's history without changing anything */
export const readHistory = async client => {
  const { rows } = await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ok");
  if (!rows[0].ok) return [];
  return (await client.query("SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at")).rows;
};

/* Where a database stands against a folder (for migrate.js --status) */
export const databaseStatus = async (url, folder) => {
  const migrations = readMigrations(folder);
  const client = new pg.Client({ connectionString: url, application_name: "school-migrate" });
  await client.connect();
  try {
    const applied = await readHistory(client);
    const { last, pending, problems, warnings } = compareHistory(migrations, applied);
    const state = problems.length
      ? "inconsistent"
      : pending.length
        ? "behind"
        : warnings.some(w => w.includes("ahead"))
          ? "ahead"
          : "current";
    return {
      state,
      applied: applied.length,
      version: tagOf(migrations, last),
      pending: pending.map(m => m.tag),
      problems,
      warnings
    };
  } finally {
    await client.end().catch(() => {});
  }
};

/* Apply what is pending; everything or nothing for this database */
export const migrateDatabase = async (url, folder, settings = env.migrations) => {
  const migrations = readMigrations(folder);
  const client = new pg.Client({ connectionString: url, application_name: "school-migrate" });
  await client.connect();
  const started = Date.now();
  try {
    await client.query("BEGIN");
    await takeLock(client, `school-migrations:${path.basename(folder)}`, settings.lockWaitSeconds);
    await client.query("SELECT set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)", [
      settings.lockTimeout,
      settings.statementTimeout
    ]);
    await client.query("CREATE SCHEMA IF NOT EXISTS drizzle");
    await client.query(HISTORY);
    const applied = await readHistory(client);
    const { last, pending, problems, warnings } = compareHistory(migrations, applied);
    if (problems.length) throw new MigrationError(problems.join("; "));
    for (const migration of pending) {
      for (const statement of migration.statements) {
        try {
          await client.query(statement);
        } catch (error) {
          const timeout =
            error.code === "55P03" ? " (lock_timeout: a long transaction holds the table; retry later)" : "";
          throw new MigrationError(`${migration.tag}: ${error.message}${timeout}`);
        }
      }
      await client.query("INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)", [
        migration.hash,
        migration.when
      ]);
    }
    /* The API's own role gets row rights on whatever exists now (roles.js) */
    if (settings.appRole) await grantRuntimeRole(client, settings.appRole);
    await client.query("COMMIT");
    return {
      before: tagOf(migrations, last),
      after: pending.length ? pending.at(-1).tag : tagOf(migrations, last),
      applied: pending.map(migration => migration.tag),
      warnings,
      durationMs: Date.now() - started
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
};

/* Held for a whole fleet run (migrate.js): a second run stops at once instead of walking
   the schools alongside the first. Returns release(). */
export const takeFleetLock = async url => {
  const client = new pg.Client({ connectionString: url, application_name: "school-migrate-fleet" });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('idle_in_transaction_session_timeout', '0', true)");
    const { rows } = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('school-migrations:fleet')) AS ok");
    if (!rows[0].ok) throw new MigrationError("another migration run is in progress (fleet lock held)");
  } catch (error) {
    await client.end().catch(() => {});
    throw error;
  }
  return async () => {
    await client.query("COMMIT").catch(() => {});
    await client.end().catch(() => {});
  };
};
