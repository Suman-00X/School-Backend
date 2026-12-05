import { Worker } from "node:worker_threads";
import { serviceUnavailable } from "../http/errors.js";
import { logger } from "../logging/logger.js";
import { counter, gauge } from "../observability/metrics.js";

/* CPU-heavy work off the event loop (AUD-007).

     const pool = createWorkerPool({ name: "timetable", file: new URL("./solve.worker.js", import.meta.url), size: 2 });
     const result = await pool.run({ kind: "CLASS", input }, { timeoutMs: 30_000, signal });

   Each task runs in a worker thread of its own, started for it and ended with it, so a task
   that runs over its time or is cancelled is stopped for certain (the thread is terminated)
   and leaves nothing behind. The worker file reads `workerData` and posts one message with
   the result; a thrown error rejects the task.

   - size: tasks that run at once in this process; more wait in line, FIFO.
   - maxQueue: tasks that may wait; one more is refused at once (503) rather than left
     waiting behind work that could take minutes.
   - timeoutMs: from the moment the task starts; then the thread is terminated and the task
     rejects with a 503 (code "timeout").
   - signal (AbortSignal): cancels a waiting task, or terminates a running one (code "cancelled").

   Observable: school_worker_tasks_total{pool,outcome}, school_worker_tasks{pool,state}. */

const tasks = counter("worker_tasks_total", "Worker-thread tasks by outcome", ["pool", "outcome"]);
const pools = new Map();
gauge("worker_tasks", "Worker-thread tasks running or waiting, per pool", () =>
  [...pools.values()].flatMap(pool => [
    { labels: { pool: pool.name, state: "running" }, value: pool.stats().running },
    { labels: { pool: pool.name, state: "waiting" }, value: pool.stats().waiting }
  ])
);

const failure = (code, message) => Object.assign(serviceUnavailable(message), { reason: code });

export const createWorkerPool = ({ name, file, size = 1, maxQueue = 20, messages = {} }) => {
  const text = {
    busy: "The server is busy with other work of this kind. Try again in a minute.",
    timeout: "The work took longer than allowed and was stopped.",
    cancelled: "The work was cancelled.",
    stopped: "The server is shutting down.",
    ...messages
  };
  for (const outcome of ["completed", "failed", "timeout", "cancelled", "refused"])
    tasks.inc({ pool: name, outcome }, 0);
  const waiting = [];
  const running = new Set();
  let stopped = false;

  const settle = (task, outcome, error, value) => {
    if (task.done) return;
    task.done = true;
    clearTimeout(task.timer);
    task.signal?.removeEventListener("abort", task.onAbort);
    running.delete(task);
    tasks.inc({ pool: name, outcome });
    if (error) task.reject(error);
    else task.resolve(value);
    next();
  };

  const start = task => {
    running.add(task);
    task.startedAt = Date.now();
    const worker = new Worker(file, { workerData: task.data });
    task.worker = worker;
    const stop = (outcome, error, value) => {
      settle(task, outcome, error, value);
      worker.terminate().catch(() => {});
    };
    task.cancel = () => stop("cancelled", failure("cancelled", text.cancelled));
    if (task.timeoutMs) {
      task.timer = setTimeout(() => {
        logger.warn({ pool: name, timeoutMs: task.timeoutMs }, "Worker task ran over its time; thread terminated");
        stop("timeout", failure("timeout", text.timeout));
      }, task.timeoutMs);
    }
    worker.once("message", value => stop("completed", null, value));
    worker.once("error", error => stop("failed", error));
    worker.once("exit", code => {
      if (!task.done) stop("failed", new Error(`Worker of pool "${name}" exited with code ${code} before answering`));
    });
  };

  const next = () => {
    while (!stopped && running.size < size && waiting.length) {
      const task = waiting.shift();
      if (!task.done) start(task);
    }
  };

  const pool = {
    name,
    stats: () => ({ running: running.size, waiting: waiting.filter(task => !task.done).length, size, maxQueue }),

    run: (data, { timeoutMs, signal } = {}) =>
      new Promise((resolve, reject) => {
        if (stopped) return reject(failure("stopped", text.stopped));
        if (signal?.aborted) return reject(failure("cancelled", text.cancelled));
        if (running.size >= size && waiting.filter(task => !task.done).length >= maxQueue) {
          tasks.inc({ pool: name, outcome: "refused" });
          return reject(failure("busy", text.busy));
        }
        const task = { data, timeoutMs, signal, resolve, reject, done: false };
        task.onAbort = () => {
          if (task.worker) task.cancel();
          else settle(task, "cancelled", failure("cancelled", text.cancelled));
        };
        signal?.addEventListener("abort", task.onAbort, { once: true });
        waiting.push(task);
        next();
      }),

    /* Shutdown: waiting tasks are refused, running ones terminated */
    stop: async () => {
      stopped = true;
      for (const task of waiting.splice(0)) settle(task, "cancelled", failure("stopped", text.stopped));
      await Promise.all(
        [...running].map(task => {
          settle(task, "cancelled", failure("stopped", text.stopped));
          return task.worker?.terminate().catch(() => {});
        })
      );
    }
  };
  pools.set(name, pool);
  return pool;
};

/* Every pool (shutdown) */
export const stopWorkerPools = () => Promise.all([...pools.values()].map(pool => pool.stop()));
