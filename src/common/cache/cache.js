import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";
import { counter, gauge } from "../observability/metrics.js";

/* Key/value cache with TTL: Redis when REDIS_URL is set, else in-process.
   Callers namespace keys by tenant: `tenant:${tenantId}:currentYear`.
   Values are stored as JSON in both stores, so callers get a private copy and
   the same types (dates come back as ISO strings) with or without Redis.

   Redis is bounded and optional at run time (AUD-071): every command gives up after
   REDIS_COMMAND_TIMEOUT_MS, and when Redis fails the cache degrades instead of failing the
   request: a read is a miss (wrap() computes), a write is skipped, a counter falls back to
   this process's memory. Security state that must not degrade silently (revocation markers)
   reads and writes with { strict: true }, which throws instead. */

const memoryStore = () => {
  const entries = new Map();
  return {
    get: async key => {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt < Date.now()) {
        entries.delete(key);
        return undefined;
      }
      return JSON.parse(entry.value);
    },
    set: async (key, value, ttlSeconds) => {
      entries.set(key, { value: JSON.stringify(value), expiresAt: Date.now() + ttlSeconds * 1000 });
    },
    del: async key => {
      entries.delete(key);
    },
    /* Counter in a fixed window that starts with the first increment */
    increment: async (key, ttlSeconds) => {
      const entry = entries.get(key);
      const live = entry && entry.expiresAt >= Date.now();
      const value = (live ? JSON.parse(entry.value) : 0) + 1;
      entries.set(key, {
        value: JSON.stringify(value),
        expiresAt: live ? entry.expiresAt : Date.now() + ttlSeconds * 1000
      });
      return {
        value,
        ttlSeconds: Math.ceil(((live ? entry.expiresAt : Date.now() + ttlSeconds * 1000) - Date.now()) / 1000)
      };
    },
    clear: async () => entries.clear(),
    size: () => entries.size
  };
};

const failures = counter("cache_errors_total", "Shared cache (Redis) operations that failed and degraded", ["op"]);
for (const op of ["get", "set", "del", "increment", "connection"]) failures.inc({ op }, 0);

/* One warning per kind of failure per 30 s: an outage must not flood the log */
const WARN_EVERY_MS = 30_000;
const warnedAt = new Map();
const warnOnce = (op, error) => {
  failures.inc({ op });
  if (Date.now() - (warnedAt.get(op) ?? 0) < WARN_EVERY_MS) return;
  warnedAt.set(op, Date.now());
  logger.warn({ err: error, op }, "Shared cache (Redis) unavailable; degrading");
};

export const createRedisStore = async (url, { commandTimeoutMs = env.redisCommandTimeoutMs } = {}) => {
  const { default: IORedis } = await import("ioredis");
  const redis = new IORedis(url, {
    lazyConnect: false,
    /* A command waits for at most one reconnection, and never longer than the timeout */
    maxRetriesPerRequest: 1,
    commandTimeout: commandTimeoutMs,
    connectTimeout: Math.max(commandTimeoutMs, 2000)
  });
  redis.on("error", error => warnOnce("connection", error));
  return {
    redis,
    get: async key => {
      const raw = await redis.get(key);
      return raw === null ? undefined : JSON.parse(raw);
    },
    set: async (key, value, ttlSeconds) => {
      await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
    },
    del: async key => {
      await redis.del(key);
    },
    increment: async (key, ttlSeconds) => {
      const [[, value], , [, ttl]] = await redis.multi().incr(key).expire(key, ttlSeconds, "NX").ttl(key).exec();
      return { value, ttlSeconds: ttl };
    },
    clear: async () => {},
    up: () => redis.status === "ready",
    ping: async () => (await redis.ping()) === "PONG",
    quit: () => redis.quit().catch(() => redis.disconnect())
  };
};

let store = memoryStore();
/* Counters while Redis fails: per process, as without Redis */
const fallback = memoryStore();

gauge("redis_up", "Whether this process's Redis connection is ready (1) or not (0); absent without Redis", () =>
  store.up ? Number(store.up()) : undefined
);

export const initCache = async () => {
  if (env.redisUrl) store = await createRedisStore(env.redisUrl);
};

export const closeCache = () => store.quit?.();

/* Tests: use another store, -> the previous one */
export const swapCacheStore = next => {
  const previous = store;
  store = next;
  return previous;
};

/* GET /ready: { configured, up } (up: a PING answered within the command timeout) */
export const cacheHealth = async () => {
  if (!store.ping) return { configured: false };
  try {
    return { configured: true, up: await store.ping() };
  } catch {
    return { configured: true, up: false };
  }
};

const degrade = async (op, run, fallbackValue, { strict } = {}) => {
  try {
    return await run();
  } catch (error) {
    if (strict) throw error;
    warnOnce(op, error);
    return typeof fallbackValue === "function" ? fallbackValue() : fallbackValue;
  }
};

export const cache = {
  /* options.strict: throw when the store fails, instead of answering "not cached" */
  get: (key, options) => degrade("get", () => store.get(key), undefined, options),
  set: (key, value, ttlSeconds = 300, options) =>
    degrade("set", () => store.set(key, value, ttlSeconds), undefined, options),
  del: (key, options) => degrade("del", () => store.del(key), undefined, options),
  /* Atomic counter: -> { value, ttlSeconds left in its window }. Safe across processes with
     Redis; while Redis fails, counted in this process. */
  increment: (key, ttlSeconds) =>
    degrade(
      "increment",
      () => store.increment(key, ttlSeconds),
      () => fallback.increment(key, ttlSeconds)
    ),
  clear: () => store.clear(),

  /* Read-through: return the cached value or compute, store and return it.
     `null` results are cached too; `undefined` is not. */
  wrap: async (key, ttlSeconds, compute) => {
    const hit = await cache.get(key);
    if (hit !== undefined) return hit;
    const value = await compute();
    if (value !== undefined) await cache.set(key, value, ttlSeconds);
    return value;
  }
};

/* The Redis client behind the cache (rate-limit store), or null without Redis */
export const redisClient = () => store.redis ?? null;
