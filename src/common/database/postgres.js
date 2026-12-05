import { sql } from "drizzle-orm";
import env from "../config/env.config.js";
import { assertDatabaseEnvironment } from "../config/environment.js";
import { logger } from "../logging/logger.js";
import { gauge } from "../observability/metrics.js";
import {
  closeTenancy,
  initTenancy,
  logConnectionBudget,
  platformDb,
  poolStats,
  runTransaction,
  tenantDb,
  waitingBySchool
} from "../tenancy/context.js";

/* PostgreSQL. `db` is the CURRENT SCHOOL's database: a proxy that resolves, on each use,
   to the database of the school whose context the code runs in (see tenancy/context.js).
   Repositories, services and transactions keep using `db` / transaction() unchanged.
   Inside transaction(fn), `db` is that transaction: a repository called without { dbc }
   joins it and never takes a second connection from the school's pool. */
export const db = new Proxy(
  {},
  {
    get: (_, property) => {
      if (property === "transaction") return transaction;
      const target = tenantDb();
      const value = target[property];
      return typeof value === "function" ? value.bind(target) : value;
    }
  }
);

/* The app passes in every module's tables (see src/database.schema.js),
   so the framework never imports module code */
export const initPostgres = schema => initTenancy(schema);

gauge("pg_pool_connections", "PostgreSQL pool connections by state (platform + open schools)", () => {
  const stats = poolStats();
  return [
    { labels: { state: "total" }, value: stats.total },
    { labels: { state: "idle" }, value: stats.idle },
    { labels: { state: "waiting" }, value: stats.waiting }
  ];
});
gauge("tenant_databases_open", "Schools whose databases are connected in this process", () => poolStats().schools);
gauge(
  "pg_pools_saturated",
  "Schools whose requests have waited longer than PG_POOL_SATURATION_MS for a database connection",
  () => poolStats().saturated
);

/* Per school, only while it waits (alert SchoolDatabasePoolWaiting names the school) */
gauge("pg_pool_waiting_by_school", "Requests waiting for a database connection, per school (schools that wait)", () =>
  waitingBySchool().map(({ school, waiting }) => ({ labels: { school }, value: waiting }))
);
gauge(
  "pg_pool_longest_wait_seconds",
  "How long the oldest request still waiting for a connection has waited, per school (schools that wait)",
  () => waitingBySchool().map(({ school, longestWaitMs }) => ({ labels: { school }, value: longestWaitMs / 1000 }))
);

export const connectPostgres = async () => {
  await platformDb().execute(sql`select 1`);
  /* APP_ENV against the database's environment marker (AUD-018) */
  const marker = await assertDatabaseEnvironment(
    async text => (await platformDb().execute(sql.raw(text))).rows,
    env.appEnv
  );
  logger.info({ appEnv: env.appEnv, databaseEnvironment: marker ?? "unmarked" }, "Platform database connected");
  logConnectionBudget();
};

export const closePostgres = () => closeTenancy();

/* Run fn(tx) in a transaction on the current school's database. Everything fn awaits that
   uses `db` runs in it too; a transaction() inside it is a savepoint of it. */
export const transaction = (fn, config) => runTransaction(fn, config);
