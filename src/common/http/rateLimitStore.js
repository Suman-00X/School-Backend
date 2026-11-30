import { MemoryStore } from "express-rate-limit";
import { redisClient } from "../cache/cache.js";
import { logger } from "../logging/logger.js";
import { counter } from "../observability/metrics.js";

/* A store for express-rate-limit shared by every API instance through Redis (AUD-042), written
   against the cache's ioredis client (no extra dependency). The client is looked up on each
   call, so limiters built when the app module loads use Redis once the cache has connected.
   Without Redis, and while Redis fails, it counts in this process (express-rate-limit's
   MemoryStore), so an outage neither blocks every request nor turns limiting off.

   Each limiter needs its own prefix (express-rate-limit refuses a shared store). Counters are
   fixed windows that start with the first hit: INCR, then PEXPIRE ... NX. */

const failures = counter("rate_limit_store_errors_total", "Rate-limit counts that fell back to process memory");
failures.inc({}, 0);
let warnedAt = 0;
const fellBack = error => {
  failures.inc();
  if (Date.now() - warnedAt < 30_000) return;
  warnedAt = Date.now();
  logger.warn({ err: error }, "Rate-limit store (Redis) unavailable; counting in this process");
};

export class SharedRateLimitStore {
  constructor(prefix) {
    this.prefix = `ratelimit:${prefix}:`;
    this.localKeys = false;
    this.memory = new MemoryStore();
  }

  init(options) {
    this.windowMs = options.windowMs;
    this.memory.init(options);
  }

  async attempt(run, fallback) {
    const redis = redisClient();
    if (!redis) return fallback();
    try {
      return await run(redis);
    } catch (error) {
      fellBack(error);
      return fallback();
    }
  }

  get(key) {
    return this.attempt(
      async redis => {
        const [[, hits], [, ttl]] = await redis
          .multi()
          .get(this.prefix + key)
          .pttl(this.prefix + key)
          .exec();
        if (hits === null) return undefined;
        return { totalHits: Number(hits), resetTime: new Date(Date.now() + Math.max(Number(ttl), 0)) };
      },
      () => this.memory.get(key)
    );
  }

  increment(key) {
    return this.attempt(
      async redis => {
        const id = this.prefix + key;
        const [[error, hits], , [, ttl]] = await redis
          .multi()
          .incr(id)
          .pexpire(id, this.windowMs, "NX")
          .pttl(id)
          .exec();
        if (error) throw error;
        return { totalHits: Number(hits), resetTime: new Date(Date.now() + Math.max(Number(ttl), 0)) };
      },
      () => this.memory.increment(key)
    );
  }

  decrement(key) {
    return this.attempt(
      redis => redis.decr(this.prefix + key),
      () => this.memory.decrement(key)
    );
  }

  resetKey(key) {
    return this.attempt(
      redis => redis.del(this.prefix + key),
      () => this.memory.resetKey(key)
    );
  }

  shutdown() {
    this.memory.shutdown?.();
  }
}
