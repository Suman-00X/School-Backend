import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/* The context of module load: no school, no request, no transaction. Jobs start from it,
   as they would in the worker process, and enter their school themselves (queue.js), so a
   job queued inside a request's transaction never runs on that transaction's connection. */
const detached = AsyncLocalStorage.snapshot();

const MAX_TIMER_MS = 2 ** 31 - 1;

/* BullMQ keeps the last 1000 completed and 5000 failed jobs (bullmq.driver.js), so a job id
   is refused as a duplicate while its job waits or runs, and for a while after. The memory
   driver keeps the same window: ids of unfinished jobs, plus the most recent finished ones
   up to this many (AUD-085: the set used to grow for ever). */
export const FINISHED_IDS_KEPT = 6000;

/* In-process job runner with retries and delays, for development and tests (production
   requires REDIS_URL). Jobs are lost on restart.
   Retries back off like BullMQ's exponential back-off: backoffMs, 2 x backoffMs, 4 x ...;
   maxBackoffMs caps the wait (tests). */
export const createMemoryDriver = ({ maxBackoffMs = Infinity, finishedIdsKept = FINISHED_IDS_KEPT } = {}) => {
  let definitions = new Map();
  let log = console;
  let running = 0;
  /* token -> time the job becomes due */
  const pending = new Map();
  const timers = new Set();
  /* job ids of jobs waiting or running; of finished jobs, oldest first (bounded) */
  const activeIds = new Set();
  const finishedIds = new Set();
  let idleWaiters = [];

  /* Idle = nothing running and nothing due now (jobs delayed into the future do not count) */
  const isIdle = () => running === 0 && ![...pending.values()].some(dueAt => dueAt <= Date.now() + 1000);

  const settleIfIdle = () => {
    if (isIdle()) {
      idleWaiters.forEach(resolve => resolve());
      idleWaiters = [];
    }
  };

  const finish = jobId => {
    if (!jobId) return;
    activeIds.delete(jobId);
    finishedIds.delete(jobId);
    finishedIds.add(jobId);
    if (finishedIds.size > finishedIdsKept) finishedIds.delete(finishedIds.values().next().value);
  };

  const run = async (name, data, attempt, definition, jobId) => {
    running++;
    try {
      await definition.handler(data, { attempt, jobName: name });
      finish(jobId);
    } catch (error) {
      if (attempt < definition.attempts) {
        schedule(
          name,
          data,
          attempt + 1,
          definition,
          Math.min(definition.backoffMs * 2 ** (attempt - 1), maxBackoffMs),
          jobId
        );
      } else {
        log.error({ err: error, job: name }, "Job failed permanently");
        finish(jobId);
      }
    } finally {
      running--;
      settleIfIdle();
    }
  };

  /* setTimeout takes at most 2^31-1 ms (24.8 days); a longer delay would fire at once
     (AUD-010). Long delays sleep in steps until the job is due. */
  const schedule = (name, data, attempt, definition, delayMs = 0, jobId) => {
    const token = {};
    const dueAt = Date.now() + delayMs;
    pending.set(token, dueAt);
    const arm = () => {
      const timer = detached(() =>
        setTimeout(
          () => {
            timers.delete(timer);
            if (dueAt > Date.now()) return arm();
            pending.delete(token);
            run(name, data, attempt, definition, jobId);
          },
          Math.min(Math.max(dueAt - Date.now(), 0), MAX_TIMER_MS)
        )
      );
      timers.add(timer);
    };
    arm();
  };

  return {
    name: "memory",

    add: async (name, data, { delayMs = 0, jobId, definition }) => {
      if (jobId) {
        if (activeIds.has(jobId) || finishedIds.has(jobId)) return { id: jobId, duplicate: true };
        activeIds.add(jobId);
      }
      schedule(name, data, 1, definition, delayMs, jobId);
      return { id: jobId ?? randomUUID() };
    },

    startWorker: async (defs, schedules, { logger, runSchedules }) => {
      definitions = defs;
      log = logger;
      if (!runSchedules) return;
      for (const [id, { jobName, everyMs, data }] of schedules) {
        if (!everyMs) continue;
        const timer = setInterval(() => {
          const definition = definitions.get(jobName);
          if (definition) schedule(jobName, data, 1, definition);
        }, everyMs);
        timer.unref();
        timers.add(timer);
        log.info({ schedule: id, everyMs }, "Schedule registered");
      }
    },

    /* How many job ids are remembered for de-duplication (tests) */
    rememberedIds: () => activeIds.size + finishedIds.size,

    counts: async () => {
      const now = Date.now() + 1000;
      const due = [...pending.values()].filter(dueAt => dueAt <= now).length;
      return { waiting: due, delayed: pending.size - due, active: running, failed: 0 };
    },

    drain: () =>
      new Promise(resolve => {
        if (isIdle()) return resolve();
        idleWaiters.push(resolve);
      }),

    /* Nothing new starts; jobs already running may finish until the deadline. Jobs still
       waiting in memory are lost (the in-process driver is not durable): counted and logged. */
    stop: async ({ deadline = Date.now() } = {}) => {
      timers.forEach(timer => clearTimeout(timer));
      timers.clear();
      const dropped = pending.size;
      pending.clear();
      activeIds.clear();
      if (dropped) log.warn?.({ dropped }, "In-process jobs dropped at shutdown (not durable without Redis)");
      while (running > 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      if (running > 0) log.warn?.({ running }, "In-process jobs still running at the shutdown deadline");
      settleIfIdle();
    }
  };
};
