/* PostgreSQL pools for tenancy/context.js: query timing, bounded waits (connection, statement,
   lock, idle-in-transaction limits), saturation tracking, and the pool + drizzle database pair */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";
import { dbTimer } from "../observability/requestStats.js";

/* Time every query (counted into the request's access-log line); slow ones are logged with
   their SQL (never the parameter values, which can hold personal data). pool.query is
   drizzle's usual path, and its time includes waiting for a free connection; promise-style
   client.query covers transactions. pool.query reaches client.query with a callback, which
   is not timed a second time. */
const timed =
  query =>
  (...args) => {
    if (typeof args.at(-1) === "function") return query(...args);
    const stop = dbTimer("postgres");
    const result = query(...args);
    if (result && typeof result.then === "function") {
      result.then(
        () => {
          const ms = stop();
          if (ms > env.slowQueryMs) {
            const text = typeof args[0] === "string" ? args[0] : args[0]?.text;
            logger.warn({ durationMs: Math.round(ms), sql: String(text ?? "").slice(0, 1000) }, "Slow database query");
          }
        },
        () => stop()
      );
    }
    return result;
  };
const timeQueries = client => {
  if (client.__timed) return;
  client.__timed = true;
  client.query = timed(client.query.bind(client));
};

/* ---- Pools: every wait is bounded (env.postgres) ----
   - a free connection within PG_CONNECTION_TIMEOUT_MS, else the request gets 503;
   - statement, lock and idle-in-transaction limits on the server. They are startup
     parameters of each connection, except behind a transaction-mode pooler (Neon's -pooler
     host, PgBouncer), which refuses those and session-level SET: there each transaction
     sets them with SET LOCAL, and single statements rely on the pooler's own limits. */
const behindPooler = url => {
  try {
    const parsed = new URL(url);
    return parsed.hostname.includes("-pooler") || parsed.searchParams.get("pgbouncer") === "true";
  } catch {
    return false;
  }
};
const timeoutsVia = url =>
  env.postgres.timeoutsVia === "auto" ? (behindPooler(url) ? "transaction" : "connection") : env.postgres.timeoutsVia;

const serverLimits = () =>
  [
    ["statement_timeout", env.postgres.statementTimeoutMs],
    ["lock_timeout", env.postgres.lockTimeoutMs],
    ["idle_in_transaction_session_timeout", env.postgres.idleInTransactionTimeoutMs]
  ].filter(([, ms]) => ms > 0);

/* "transaction" mode: the limits as the first statement of every transaction */
const limitTransactions = (database, limits) => {
  if (!limits.length) return database;
  const begin = database.transaction.bind(database);
  const setLocal = sql`select ${sql.join(
    limits.map(([name, ms]) => sql`set_config(${name}, ${String(ms)}, true)`),
    sql`, `
  )}`;
  database.transaction = (fn, config) =>
    begin(async tx => {
      await tx.execute(setLocal);
      return fn(tx);
    }, config);
  return database;
};

/* Saturation: requests waiting for one of the pool's connections. pg-pool counts them
   (waitingCount) but not for how long, so every checkout is timed. A wait longer than
   PG_POOL_SATURATION_MS is logged (at most once a minute per pool) and reported by
   GET /ready and school_pg_pools_saturated while it lasts. */
const SATURATION_LOG_EVERY_MS = 60_000;
const watchWaits = (pool, where) => {
  const waits = new Set();
  let loggedAt = 0;
  const done = (wait, error) => {
    waits.delete(wait);
    const waitedMs = Date.now() - wait.since;
    const limit = env.postgres.saturationMs;
    if (!limit || waitedMs < limit || Date.now() - loggedAt < SATURATION_LOG_EVERY_MS) return;
    loggedAt = Date.now();
    logger.warn(
      {
        ...where,
        waitedMs,
        gotConnection: !error,
        waiting: pool.waitingCount,
        connections: pool.totalCount,
        max: pool.options.max
      },
      "Database pool saturated: requests wait for a connection"
    );
  };
  const connect = pool.connect.bind(pool);
  pool.connect = callback => {
    const wait = { since: Date.now() };
    waits.add(wait);
    if (typeof callback === "function") {
      return connect((error, client, release) => {
        done(wait, error);
        callback(error, client, release);
      });
    }
    return connect().then(
      client => {
        done(wait);
        return client;
      },
      error => {
        done(wait, error);
        throw error;
      }
    );
  };
  /* -> how long the oldest request still waiting has waited (0: none) */
  pool.longestWaitMs = () => {
    let oldest = Infinity;
    for (const wait of waits) oldest = Math.min(oldest, wait.since);
    return oldest === Infinity ? 0 : Date.now() - oldest;
  };
};

/* A pool and its drizzle database. `where` names it in log lines ({ tenantId } or
   { database: "platform" }). */
export const openPool = (connectionString, { max, idleTimeoutMillis, schema, where }) => {
  const via = timeoutsVia(connectionString);
  const pool = new pg.Pool({
    connectionString,
    max,
    ...(idleTimeoutMillis && { idleTimeoutMillis }),
    connectionTimeoutMillis: env.postgres.connectionTimeoutMs,
    ...(via === "connection" && Object.fromEntries(serverLimits()))
  });
  pool.query = timed(pool.query.bind(pool));
  watchWaits(pool, where);
  pool.on("connect", client => {
    timeQueries(client);
    /* pg-pool listens for errors on idle clients only. A client checked out by a request (a
       transaction waiting between two statements) that loses its connection (the server
       ends the session, a failover, the idle-in-transaction limit) would otherwise emit an
       unhandled 'error' and end the process for every school. With this listener only the
       request using it fails, and the pool discards the client when it is released. */
    client.on("error", error => logger.error({ err: error, ...where }, "Database connection lost"));
  });
  /* Idle clients: pg-pool removes the client; the listener above has logged it */
  pool.on("error", () => {});
  const database = drizzle({ client: pool, ...(schema && { schema }) });
  return { pool, db: via === "transaction" ? limitTransactions(database, serverLimits()) : database };
};
