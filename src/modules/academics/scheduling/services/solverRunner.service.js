import env from "../../../../common/config/env.config.js";
import { cache } from "../../../../common/cache/cache.js";
import { conflict } from "../../../../common/http/errors.js";
import { createWorkerPool } from "../../../../common/workers/workerPool.js";
import { DEFAULT_TIME_LIMIT_MS, MAX_TIME_LIMIT_MS } from "../constants/scheduling.constants.js";

/* The solvers run in worker threads (AUD-007): a solve of up to a minute never holds the
   API's event loop, so every other request of every school is answered meanwhile.

   - TIMETABLE_SOLVER_THREADS solves at once per process, TIMETABLE_SOLVER_QUEUE more wait;
     beyond that the request is refused (503) rather than queued for minutes.
   - The solver stops itself at the request's time limit (timeLimitMs) with the best timetable
     found so far; a solve still running TIMETABLE_SOLVER_GRACE_MS later is terminated (503).
   - A request whose client goes away (or an AbortSignal) cancels its solve.
   - One generation at a time per school (shared by every process through the cache): a
     second one while the first runs gets 409. */

const pool = createWorkerPool({
  name: "timetable-solver",
  file: new URL("../solvers/solver.worker.js", import.meta.url),
  size: env.scheduling.solverThreads,
  maxQueue: env.scheduling.solverQueue,
  messages: {
    busy: "The server is generating other timetables right now. Try again in a minute.",
    timeout:
      "Generating the timetable took too long and was stopped. Plan fewer sections at a time, or lower attempts.",
    cancelled: "Timetable generation was cancelled.",
    stopped: "The server is restarting; generate the timetable again in a moment."
  }
});

const lockKey = tenantId => `scheduling:generating:${tenantId}`;

export const solverRunner = {
  /* kind CLASS | EXAM; input: the solver's own input (timeLimitMs included) -> its result */
  solve: (kind, input, { signal } = {}) =>
    pool.run(
      { kind, input },
      { timeoutMs: (input.timeLimitMs ?? DEFAULT_TIME_LIMIT_MS) + env.scheduling.solverGraceMs, signal }
    ),

  /* fn() while holding the school's generation lock */
  exclusive: async (tenantId, fn) => {
    const ttlSeconds = Math.ceil((MAX_TIME_LIMIT_MS + env.scheduling.solverGraceMs) / 1000) + 60;
    const { value } = await cache.increment(lockKey(tenantId), ttlSeconds);
    if (value !== 1) {
      throw conflict(
        "A timetable is already being generated for this school. Wait for it to finish, then generate again."
      );
    }
    try {
      return await fn();
    } finally {
      await cache.del(lockKey(tenantId));
    }
  },

  stats: () => pool.stats()
};
