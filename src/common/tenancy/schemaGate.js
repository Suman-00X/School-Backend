import env from "../config/env.config.js";
import { serviceUnavailable } from "../http/errors.js";
import { logger } from "../logging/logger.js";
import { gauge } from "../observability/metrics.js";
import { TENANT_MIGRATIONS, expectedVersion } from "./migrator.js";

/* Version gate: a school whose database has not received every migration of this code
   (a failed or pending `npm run db:migrate`) is refused with 503 instead of failing later
   on a missing column, and is logged and counted. Checked once per school per process
   (re-checked every 10 s while behind). A database AHEAD of the code (a newer release
   rolling out) is served: migrations are backwards compatible (expand/contract).
   TENANT_SCHEMA_CHECK=warn logs without refusing; off skips the check. */

const current = new Set();
const behind = new Map();
const RECHECK_MS = 10_000;

gauge("tenant_schemas_behind", "Schools seen with a database behind the code's migrations", () => behind.size);

/* The newest applied migration; 0 when the database has no history at all; null when the
   API's role may not read it (then the school is served and a warning says how to fix it) */
const versionOf = async (pool, record) => {
  try {
    const { rows } = await pool.query("SELECT max(created_at)::bigint AS last FROM drizzle.__drizzle_migrations");
    return rows[0].last === null ? 0 : Number(rows[0].last);
  } catch (error) {
    if (error.code === "42P01" || error.code === "3F000") return 0;
    if (error.code === "42501") {
      logger.warn(
        { tenant: record.code },
        "Cannot read the school's schema version: run npm run db:migrate with DATABASE_APP_ROLE set (grants SELECT on drizzle.__drizzle_migrations)"
      );
      return null;
    }
    throw error;
  }
};

export const assertSchemaCurrent = async (record, pool) => {
  if (env.tenancy.schemaCheck === "off" || current.has(record.id)) return;
  let seen = behind.get(record.id);
  if (!seen || seen.checkedAt + RECHECK_MS < Date.now()) {
    const version = await versionOf(pool, record);
    const expected = expectedVersion(TENANT_MIGRATIONS);
    if (version === null || version >= expected.when) {
      current.add(record.id);
      behind.delete(record.id);
      return;
    }
    seen = { version, checkedAt: Date.now() };
    behind.set(record.id, seen);
    logger.error(
      { tenant: record.code, schemaVersion: version, expected: expected.tag },
      "School database schema is behind the code: run npm run db:migrate"
    );
  }
  if (env.tenancy.schemaCheck !== "warn") {
    throw serviceUnavailable("This school's data is being upgraded. Please try again in a few minutes.");
  }
};

/* After a migration run in this process, or in tests */
export const resetSchemaChecks = () => {
  current.clear();
  behind.clear();
};
