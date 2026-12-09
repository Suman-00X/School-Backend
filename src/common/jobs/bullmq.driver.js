import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";

const QUEUE = "school-jobs";

/* A promise that gives up after ms (the work itself may still finish later) */
const within = (promise, ms, what) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms);
    })
  ]).finally(() => clearTimeout(timer));
};

/* Durable jobs on Redis: survive restarts, shared by every API instance,
   processed by the worker process.
   Producing is bounded (AUD-071): adding a job gives up after JOBS_ENQUEUE_TIMEOUT_MS
   instead of waiting for Redis for ever (BullMQ waits for a connection before it sends
   anything); the caller's outbox row keeps the job until Redis takes it. The worker's own
   connection keeps BullMQ's required settings (blocking reads, unlimited retries). */
export const createBullDriver = (
  redisUrl,
  { queueName = QUEUE, enqueueTimeoutMs = env.jobs.enqueueTimeoutMs } = {}
) => {
  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: 1,
    commandTimeout: enqueueTimeoutMs,
    connectTimeout: Math.max(enqueueTimeoutMs, 2000)
  });
  let warnedAt = 0;
  connection.on("error", error => {
    if (Date.now() - warnedAt < 30_000) return;
    warnedAt = Date.now();
    logger.warn({ err: error }, "Job queue (Redis) connection failed");
  });
  const queue = new Queue(queueName, { connection });
  queue.on("error", () => {});
  let worker = null;
  /* BullMQ leaves a connection it was given open on close(): quit it in stop() */
  let workerConnection = null;

  return {
    name: "bullmq",

    add: (name, data, { delayMs, jobId, definition }) =>
      within(
        queue.add(name, data, {
          delay: delayMs,
          jobId,
          attempts: definition.attempts,
          backoff: { type: "exponential", delay: definition.backoffMs },
          ...(definition.priority && { priority: definition.priority }),
          removeOnComplete: { count: 1000 },
          removeOnFail: { count: 5000 }
        }),
        enqueueTimeoutMs,
        "The job queue (Redis)"
      ),

    ping: () => within(connection.ping(), enqueueTimeoutMs, "The job queue (Redis)"),

    counts: () =>
      within(queue.getJobCounts("waiting", "delayed", "active", "failed"), enqueueTimeoutMs, "The job queue (Redis)"),

    startWorker: async (definitions, schedules, { logger, runSchedules }) => {
      worker = new Worker(
        queueName,
        async job => {
          const definition = definitions.get(job.name);
          if (!definition) throw new Error(`No handler for job "${job.name}"`);
          return definition.handler(job.data, { attempt: job.attemptsMade + 1, jobName: job.name });
        },
        { connection: (workerConnection = new IORedis(redisUrl, { maxRetriesPerRequest: null })), concurrency: 5 }
      );
      worker.on("failed", (job, error) =>
        logger.error({ err: error, job: job?.name, attempt: job?.attemptsMade }, "Job failed")
      );

      if (!runSchedules) return;
      /* Cron patterns are UTC whatever the server's zone (school times: localTime schedules) */
      for (const [id, { jobName, everyMs, cron, data }] of schedules) {
        await queue.upsertJobScheduler(id, cron ? { pattern: cron, tz: "UTC" } : { every: everyMs }, {
          name: jobName,
          data
        });
        logger.info({ schedule: id, cron, everyMs }, "Schedule registered");
      }
      /* A schedule removed from the code (or renamed) is removed from Redis too */
      for (const scheduler of await queue.getJobSchedulers()) {
        if (schedules.has(scheduler.key)) continue;
        await queue.removeJobScheduler(scheduler.key);
        logger.info({ schedule: scheduler.key }, "Schedule no longer defined; removed");
      }
    },

    /* The worker finishes its active jobs until the deadline, then lets go of them (BullMQ
       hands a job whose worker vanished to another worker as stalled) */
    stop: async ({ deadline = Date.now() + 10_000 } = {}) => {
      if (worker) {
        await within(worker.close(), Math.max(deadline - Date.now(), 0), "Closing the job worker").catch(error => {
          logger.warn({ err: error }, "Jobs still running at the shutdown deadline; closing anyway");
          return worker.close(true);
        });
      }
      await workerConnection?.quit().catch(() => workerConnection.disconnect());
      await within(queue.close(), enqueueTimeoutMs, "Closing the job queue").catch(() => {});
      await connection.quit().catch(() => connection.disconnect());
    }
  };
};
