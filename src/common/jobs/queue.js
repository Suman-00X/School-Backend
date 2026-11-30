import { AsyncLocalStorage } from "node:async_hooks";
import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";
import { reportError } from "../observability/errorReporter.js";
import { counter, histogram } from "../observability/metrics.js";
import { currentTenantId, listTenantRecords, runInTenant } from "../tenancy/context.js";
import { createMemoryDriver } from "./memory.driver.js";
import { relayAll, startOutboxRelay, writeToOutbox } from "./outbox.js";

/* Background jobs.

     export const sendEmailJob = defineJob("communication.sendEmail", async (data, { attempt }) => { ... });
     await sendEmailJob.enqueue({ to, subject });

   With REDIS_URL, jobs go to BullMQ and run in the worker process (src/worker.js). Redis is
   required in production. Without it (development, tests) an in-process driver runs them in
   the API process; they do not survive a restart there.
   Handlers must be idempotent: a job can run more than once after a failure.

   Database per school: a job runs inside its school's databases (data.tenantId). enqueue()
   stamps the current school onto the job when the caller does not. A schedule runs its job
   once per active school (see defineSchedule).

   Durability (AUD-011): a job queued inside a school's context outside a job handler (a
   request, a script) goes through that school's outbox (outbox.js): written in the open
   transaction if there is one, handed to the queue after the commit, relayed later if the
   queue did not take it. Jobs queued by a job handler go to the queue directly: the handler
   fails (and is retried) if the queue does not take them. */

const definitions = new Map();
const schedules = new Map();
let driver = null;
let stopRelay = null;

/* Set while a job handler runs */
const jobScope = new AsyncLocalStorage();
export const inJob = () => Boolean(jobScope.getStore());

const jobRuns = counter("jobs_total", "Job attempts by outcome", ["job", "outcome"]);
const jobDuration = histogram("job_duration_seconds", "Job attempt duration", ["job"]);

/* Every attempt is measured; a job that fails its last attempt is reported */
const instrument = (name, handler, attempts) => async (data, info) => {
  const start = process.hrtime.bigint();
  try {
    const run = () => jobScope.run({ name }, () => handler(data, info));
    const result = await (data?.tenantId ? runInTenant(data.tenantId, run) : run());
    jobRuns.inc({ job: name, outcome: "completed" });
    return result;
  } catch (error) {
    const final = info.attempt >= attempts;
    jobRuns.inc({ job: name, outcome: final ? "failed" : "retried" });
    const durationMs = Math.round(Number(process.hrtime.bigint() - start) / 1e6);
    logger[final ? "error" : "warn"](
      { err: error, job: name, attempt: info.attempt, of: attempts, tenantId: data?.tenantId, durationMs },
      final ? `Job ${name} failed for good` : `Job ${name} failed; will retry`
    );
    if (final) reportError(error, { source: "job", job: name, tenantId: data?.tenantId });
    throw error;
  } finally {
    jobDuration.observe({ job: name }, Number(process.hrtime.bigint() - start) / 1e9);
  }
};

export const defineJob = (name, handler, { attempts = 3, backoffMs = 5000 } = {}) => {
  if (definitions.has(name)) throw new Error(`Job "${name}" is already defined`);
  definitions.set(name, { handler: instrument(name, handler, attempts), attempts, backoffMs });
  return { name, enqueue: (data, options) => enqueue(name, data, options) };
};

/* Recurring job. `cron` is used with Redis (BullMQ); `everyMs` in-process.
   perTenant (default): each run enqueues the job once for every active school, each in its
   own databases; false: once, with no school (platform-level work). */
export const defineSchedule = (id, { job, everyMs, cron, data = {}, perTenant = true }) => {
  if (!perTenant) {
    schedules.set(id, { jobName: job.name, everyMs, cron, data });
    return;
  }
  const fanOut = `schedule:${id}`;
  if (!definitions.has(fanOut)) {
    defineJob(
      fanOut,
      async () => {
        for (const school of await listTenantRecords({ status: "ACTIVE" })) {
          await enqueue(job.name, { ...data, tenantId: school.id });
        }
      },
      { attempts: 3 }
    );
  }
  schedules.set(id, { jobName: fanOut, everyMs, cron, data: {} });
};

const getDriver = () => {
  if (!driver) throw new Error("Jobs not started: call startJobs() first");
  return driver;
};

const unknownJob = name => Object.assign(new Error(`Unknown job "${name}"`), { unknownJob: true });

/* Straight to the queue: { name, data, options } */
const dispatch = ({ name, data, options }) => {
  const definition = definitions.get(name);
  if (!definition) throw unknownJob(name);
  return getDriver().add(name, data, { ...options, definition });
};

const prepare = ({ name, data = {}, options = {} }) => {
  if (!definitions.has(name)) throw unknownJob(name);
  const tenantId = data?.tenantId ?? currentTenantId();
  return { name, data: tenantId ? { ...data, tenantId } : data, options };
};

/* Through the current school's outbox: inside a school's context, outside a job handler,
   for that school's own jobs */
const viaOutbox = jobs => {
  const tenantId = currentTenantId();
  return Boolean(tenantId) && !inJob() && jobs.every(job => job.data?.tenantId === tenantId && !job.options.direct);
};

/* Several jobs at once (one outbox write): [{ name, data, options }] -> [{ id }] */
export const enqueueMany = async items => {
  const jobs = items.map(prepare);
  if (!jobs.length) return [];
  if (viaOutbox(jobs)) return writeToOutbox(jobs, dispatch);
  const results = [];
  for (const job of jobs) results.push(await dispatch(job));
  return results;
};

/* options: { delayMs, jobId, direct } (direct: skip the outbox) */
export const enqueue = async (name, data = {}, options = {}) => (await enqueueMany([{ name, data, options }]))[0];

/* Hand over outbox rows the queue has not taken: every active school, or { tenantIds } */
export const relayOutbox = options => relayAll(dispatch, options);

/* worker: run handlers in this process (API in memory mode, or src/worker.js).
   redisUrl / queueName: for tests of the BullMQ driver. */
export const startJobs = async ({ worker = true, redisUrl = env.redisUrl, queueName } = {}) => {
  if (driver) return driver;
  if (redisUrl) {
    const { createBullDriver } = await import("./bullmq.driver.js");
    driver = createBullDriver(redisUrl, { queueName });
  } else {
    driver = createMemoryDriver({ maxBackoffMs: env.isTest ? 50 : undefined });
  }
  if (worker) await driver.startWorker(definitions, schedules, { logger, runSchedules: !env.isTest });
  /* Tests call relayOutbox() themselves */
  if (!env.isTest) stopRelay = startOutboxRelay(dispatch, { sweepAll: worker });
  logger.info({ driver: driver.name, worker }, "Jobs started");
  return driver;
};

export const stopJobs = async () => {
  await stopRelay?.();
  stopRelay = null;
  await driver?.stop();
  driver = null;
};

/* Tests: wait until every queued job has finished (in-process driver only) */
export const drainJobs = () => getDriver().drain?.();

export const jobsDriverName = () => driver?.name;
export const definedJobNames = () => [...definitions.keys()];
