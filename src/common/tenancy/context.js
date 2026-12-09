import { AsyncLocalStorage } from "node:async_hooks";
import { eq, or, sql } from "drizzle-orm";
import mongoose from "mongoose";
import env from "../config/env.config.js";
import { cache } from "../cache/cache.js";
import { decryptField } from "../crypto/fieldEncryption.js";
import { notFound, schoolSuspended } from "../http/errors.js";
import { logger } from "../logging/logger.js";
import { counter } from "../observability/metrics.js";
import { openPool } from "./pools.js";
import { platformTenants } from "./registry.schema.js";
import { assertSchemaCurrent } from "./schemaGate.js";

/* Database per school (D-45).

   The platform database (DATABASE_URL) is a registry of schools. Each school's data lives in
   its own PostgreSQL database and its own MongoDB database, so one school's records are
   never in the same database as another's.

   runInTenant(tenantId, fn) runs fn with that school's connections in an AsyncLocalStorage
   context. Everything inside (repositories through `db`, transactions, Mongoose models,
   jobs it enqueues) uses that school's databases without being told. Requests enter it
   after authentication; background jobs by their tenantId. */

const storage = new AsyncLocalStorage();
let tenantSchema = {};
let platform = null;

/* tenantId -> { pool, db, mongo, lastUsed } (least recently used ones are closed) */
const connections = new Map();
const opening = new Map();

export const initTenancy = schema => {
  tenantSchema = schema;
  if (!platform) {
    platform = openPool(env.databaseUrl, { max: env.pgPoolMax, where: { database: "platform" } });
  }
};

export const platformDb = () => {
  if (!platform) throw new Error("Tenancy not initialised: call initTenancy() first");
  return platform.db;
};

/* ---- Registry ---- */

const REGISTRY_TTL_SECONDS = 60;
const registryKey = tenantId => `platform:tenant:${tenantId}`;

export const tenantRecord = tenantId =>
  cache.wrap(registryKey(tenantId), REGISTRY_TTL_SECONDS, async () => {
    const [row] = await platformDb().select().from(platformTenants).where(eq(platformTenants.id, tenantId)).limit(1);
    return row ?? null;
  });

/* By its code, or a code it had before a re-code (links and sign-ins naming the old code
   still reach it; former codes are never given to another school) */
export const tenantRecordByCode = async code => {
  const wanted = String(code).trim().toUpperCase();
  const [row] = await platformDb()
    .select()
    .from(platformTenants)
    .where(or(eq(platformTenants.code, wanted), sql`${wanted} = ANY(${platformTenants.formerCodes})`))
    .orderBy(sql`${platformTenants.code} = ${wanted} DESC`)
    .limit(1);
  return row ?? null;
};

export const listTenantRecords = ({ status } = {}) =>
  platformDb()
    .select()
    .from(platformTenants)
    .where(status ? eq(platformTenants.status, status) : undefined)
    .orderBy(platformTenants.code);

/* Re-read a school's registry entry on next use (e.g. after a rename) */
export const refreshTenantRecord = tenantId => cache.del(registryKey(tenantId));

/* Drop a school's entry and close its connections (suspension, deletion) */
export const forgetTenantRecord = async tenantId => {
  await cache.del(registryKey(tenantId));
  const open = connections.get(tenantId);
  connections.delete(tenantId);
  await closeConnection(open);
};

/* ---- Where a school's data lives ---- */

export const databaseUrlFor = record =>
  record.databaseUrl
    ? decryptField(record.databaseUrl)
    : env.tenancy.databaseUrlTemplate.replace("{database}", record.databaseName);

export const mongoUrlFor = record =>
  record.mongoUrl
    ? decryptField(record.mongoUrl)
    : env.tenancy.mongoUrlTemplate.replace("{database}", record.mongoDatabaseName);

/* ---- Connections ---- */

/* useDb(name, { useCache: true }) keeps a handle in the shared connection's caches for ever,
   so every school ever opened stayed in memory after its pool was closed (AUD-085). Closing
   a school drops its handle from those caches. Whoever still holds the handle can go on
   using it (the client is shared); the next open builds a fresh one. */
export const forgetSharedMongoHandle = handle => {
  const shared = mongoose.connection;
  if (!handle || handle === shared) return;
  if (shared.relatedDbs?.[handle.name] === handle) delete shared.relatedDbs[handle.name];
  if (Array.isArray(shared.otherDbs)) shared.otherDbs = shared.otherDbs.filter(db => db !== handle);
};

const closeConnection = async open => {
  if (!open) return;
  if (!open.ownMongo) forgetSharedMongoHandle(open.mongo);
  await Promise.allSettled([open.pool.end(), open.ownMongo ? open.mongo.close() : null]);
};

/* At most TENANT_MAX_OPEN schools keep their connections open per process. A school's
   connections are closed only when nothing uses them: no request or job inside the school
   (`users`), no checked-out connection and nobody waiting for one. When every school over
   the cap is busy, the cap is exceeded for a while and the next school to go idle is closed
   then. Closing happens in the background: no request waits for another school's pool to
   drain (AUD-088). */
const evictions = counter(
  "tenant_pool_evictions_total",
  "Idle school connection pools closed to stay under TENANT_MAX_OPEN"
);
const inUse = entry => entry.users > 0 || entry.pool.totalCount > entry.pool.idleCount || entry.pool.waitingCount > 0;

const evictIdle = () => {
  const excess = connections.size - env.tenancy.maxOpenTenants;
  if (excess <= 0) return;
  const idle = [...connections.entries()]
    .filter(([, entry]) => !inUse(entry))
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [tenantId, entry] of idle.slice(0, excess)) {
    connections.delete(tenantId);
    evictions.inc();
    closeConnection(entry);
  }
};

const open = async record => {
  const { pool, db } = openPool(databaseUrlFor(record), {
    max: env.tenancy.poolMaxPerTenant,
    idleTimeoutMillis: 30_000,
    schema: tenantSchema,
    where: { tenantId: record.id }
  });
  /* A school's own MongoDB string gets its own connection; otherwise the shared cluster is reused */
  const ownMongo = Boolean(record.mongoUrl);
  const mongo = ownMongo
    ? await mongoose.createConnection(mongoUrlFor(record), { autoIndex: !env.isProduction }).asPromise()
    : mongoose.connection.useDb(record.mongoDatabaseName, { useCache: true });
  return { pool, db, mongo, ownMongo, code: record.code, lastUsed: Date.now(), users: 0 };
};

/* -> the school's connections, counted as in use until release(entry). The count is taken
   in the same step that finds or registers the entry, so an eviction can never slip in
   between. */
const acquire = record => {
  const existing = connections.get(record.id);
  if (existing) {
    existing.users += 1;
    existing.lastUsed = Date.now();
    return existing;
  }
  let pending = opening.get(record.id);
  if (!pending) {
    pending = { waiters: 0 };
    pending.entry = open(record)
      .then(opened => {
        opened.users = pending.waiters;
        connections.set(record.id, opened);
        return opened;
      })
      .finally(() => opening.delete(record.id));
    opening.set(record.id, pending);
  }
  pending.waiters += 1;
  return pending.entry;
};

const release = entry => {
  entry.users -= 1;
  entry.lastUsed = Date.now();
  evictIdle();
};

/* Run fn inside a school's databases. A suspended school's databases are closed to everyone
   (403 SCHOOL_SUSPENDED), except for allowSuspended: the platform's own lifecycle work and
   sign-in's password check (so a right password hears "suspended", a wrong one does not). */
export const runInTenant = async (tenantId, fn, { allowSuspended = false } = {}) => {
  const current = storage.getStore();
  if (current?.tenantId === tenantId) return fn();
  const record = tenantId ? await tenantRecord(tenantId) : null;
  if (!record) throw notFound("School");
  if (record.status !== "ACTIVE" && !allowSuspended) throw schoolSuspended();
  const entry = await acquire(record);
  evictIdle();
  try {
    /* Refuses a school whose database is behind this code's migrations (schemaGate.js) */
    await assertSchemaCurrent(record, entry.pool);
    return await storage.run({ tenantId, db: entry.db, mongo: entry.mongo, entry }, fn);
  } finally {
    release(entry);
  }
};

/* Keep the current school's connections counted as in use until done() is called: for
   work that outlives the function given to runInTenant, such as an HTTP request whose
   middleware chain returns before the response is sent. -> done (safe to call twice) */
export const holdCurrentTenant = () => {
  const entry = storage.getStore()?.entry;
  if (!entry) return () => {};
  entry.users += 1;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    release(entry);
  };
};

export const currentTenantId = () => storage.getStore()?.tenantId ?? null;

const store = () => {
  const current = storage.getStore();
  if (!current) throw new Error("No school context: this code must run inside runInTenant()");
  return current;
};

/* ---- Transactions ----
   transaction(fn) (database/postgres.js) lends its handle to the school's context while fn
   runs, so whatever fn calls that reaches the database through `db` (a repository called
   without { dbc }) joins the open transaction instead of taking a second connection from
   the school's pool. Holding one connection while waiting for another froze whole schools
   once a few such transactions ran at once (AUD-001). Work that fn starts without awaiting
   it (a timer, an un-awaited promise) uses the pool again once the transaction has ended. */
export const runTransaction = (fn, config) => {
  const current = store();
  const outer = current.tx?.open ? current.tx : null;
  let committed = null;
  const body = async handle => {
    const tx = { handle, open: true, nested: Promise.resolve(), afterCommit: [] };
    try {
      const result = await storage.run({ ...current, tx }, () => fn(handle));
      committed = tx.afterCommit;
      return result;
    } finally {
      tx.open = false;
    }
  };
  /* The outermost transaction committed: run what its body (and its savepoints that were
     kept) registered with afterCommit(), in the order registered */
  const runHooks = async result => {
    for (const hook of committed ?? []) {
      try {
        await hook();
      } catch (error) {
        logger.error({ err: error }, "After-commit hook failed");
      }
    }
    return result;
  };
  if (!outer) return current.db.transaction(body, config).then(runHooks);
  /* Inside a transaction: a savepoint on the same connection. A connection's savepoints
     nest and cannot interleave, so savepoints started side by side take turns. A savepoint
     that was kept hands its hooks to the transaction around it; a rolled-back one drops them. */
  const run = outer.nested.then(() =>
    outer.open
      ? outer.handle.transaction(body).then(result => {
          outer.afterCommit.push(...(committed ?? []));
          return result;
        })
      : current.db.transaction(body, config).then(runHooks)
  );
  outer.nested = run.catch(() => {});
  return run;
};

/* Run fn once the current transaction has committed (at once outside a transaction); never
   if it rolls back. Used by the job outbox to hand rows to the queue after the commit. */
export const afterCommit = async fn => {
  const tx = storage.getStore()?.tx;
  if (tx?.open) tx.afterCommit.push(fn);
  else await fn();
};

/* The current school's database: its open transaction, if any, else its pool */
export const tenantDb = () => {
  const current = store();
  return current.tx?.open ? current.tx.handle : current.db;
};
export const inTransaction = () => Boolean(storage.getStore()?.tx?.open);
export const tenantMongo = () => store().mongo;

/* The most PostgreSQL connections this process can open: every open school's pool full,
   plus the platform pool. Over the cap a busy school is not closed, so the real peak can
   pass it for a while (see evictIdle). */
export const connectionBudget = () => {
  const { maxOpenTenants, poolMaxPerTenant } = env.tenancy;
  return {
    perProcess: maxOpenTenants * poolMaxPerTenant + env.pgPoolMax,
    schools: maxOpenTenants,
    perSchool: poolMaxPerTenant,
    platform: env.pgPoolMax,
    ceiling: env.postgres.connectionCeiling
  };
};

/* At start-up: the budget, and a warning when it is above PG_CONNECTION_CEILING */
export const logConnectionBudget = () => {
  const budget = connectionBudget();
  if (budget.ceiling && budget.perProcess > budget.ceiling) {
    logger.warn(
      budget,
      `This process may open ${budget.perProcess} PostgreSQL connections (TENANT_MAX_OPEN ${budget.schools} x TENANT_POOL_MAX ${budget.perSchool} + PG_POOL_MAX ${budget.platform}), above PG_CONNECTION_CEILING ${budget.ceiling}: lower them, or use a pooler (see OPERATIONS.md, connection budget)`
    );
  } else {
    logger.info(budget, "PostgreSQL connection budget");
  }
  return budget;
};

/* Schools whose requests have waited for a connection longer than PG_POOL_SATURATION_MS
   (still waiting now) -> [{ tenantId, waiting, longestWaitMs, connections, max }] */
export const saturatedSchools = () => {
  const limit = env.postgres.saturationMs;
  if (!limit) return [];
  return [...connections.entries()]
    .map(([tenantId, open]) => ({
      tenantId,
      waiting: open.pool.waitingCount,
      longestWaitMs: open.pool.longestWaitMs(),
      connections: open.pool.totalCount,
      max: open.pool.options.max
    }))
    .filter(school => school.longestWaitMs >= limit);
};

/* Schools with requests waiting for a connection right now, for the per-school gauges
   (only schools that wait are listed, so the series stay few)
   -> [{ school (its code), waiting, longestWaitMs }] */
export const waitingBySchool = () =>
  [...connections.values()]
    .filter(open => open.pool.waitingCount > 0)
    .map(open => ({ school: open.code, waiting: open.pool.waitingCount, longestWaitMs: open.pool.longestWaitMs() }));

/* Pools for the metrics gauges */
export const poolStats = () => {
  const pools = [platform?.pool, ...[...connections.values()].map(open => open.pool)].filter(Boolean);
  const total = key => pools.reduce((sum, pool) => sum + pool[key], 0);
  return {
    total: total("totalCount"),
    idle: total("idleCount"),
    waiting: total("waitingCount"),
    schools: connections.size,
    saturated: saturatedSchools().length
  };
};

export const closeTenancy = async () => {
  const open = [...connections.values()];
  connections.clear();
  await Promise.allSettled(open.map(closeConnection));
  await platform?.pool.end();
  platform = null;
};
