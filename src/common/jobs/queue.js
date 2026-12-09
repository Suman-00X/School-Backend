import { AsyncLocalStorage } from "node:async_hooks";
import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";
import { reportError } from "../observability/errorReporter.js";
import { counter, gauge, histogram } from "../observability/metrics.js";
import { TRACE_KEY, traceCarrier, traceJob } from "../observability/tracing.js";
import { currentTenantId, listTenantRecords, runInTenant, tenantRecord } from "../tenancy/context.js";
import { cache } from "../cache/cache.js";
import { tenantTimeZone } from "../tenancy/tenant.service.js";
import { moduleOnFor, switchOf } from "../tenancy/moduleSwitches.js";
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

/* Queue depth by state, refreshed every 15 s from the driver (AUD-074) */
const QUEUE_STATES = ["waiting", "delayed", "active", "failed"];
let queueCounts = null;
gauge("jobs_queue", "Jobs in the queue by state (BullMQ: all processes; in-process: this one)", () =>
  queueCounts ? QUEUE_STATES.map(state => ({ labels: { state }, value: queueCounts[state] ?? 0 })) : undefined
);
let countsTimer = null;
const refreshQueueCounts = async () => {
  try {
    queueCounts = (await driver?.counts?.()) ?? queueCounts;
  } catch {
    /* Redis unavailable: keep the last figures (school_redis_up shows the outage) */
  }
};

/* A school's jobs wait while it is suspended (AUD-038): the job is put back with a delay and
   runs once the school is resumed; after PAUSE_LIMIT_MS of waiting, or when the school no
   longer exists (deleted), it is dropped. -> true when the job must not run now */
const PAUSE_RETRY_MS = 6 * 60 * 60 * 1000;
const PAUSE_LIMIT_MS = 60 * 24 * 60 * 60 * 1000;
const setAside = async (name, data) => {
  const school = await tenantRecord(data.tenantId);
  if (school?.status === "ACTIVE") return false;
  const pausedSince = data.pausedSince ?? Date.now();
  if (!school || Date.now() - pausedSince > PAUSE_LIMIT_MS) {
    jobRuns.inc({ job: name, outcome: "dropped" });
    logger.warn(
      { job: name, tenantId: data.tenantId },
      school ? "Job dropped: the school stayed suspended" : "Job dropped: the school no longer exists"
    );
    return true;
  }
  jobRuns.inc({ job: name, outcome: "paused" });
  await enqueue(name, { ...data, pausedSince }, { delayMs: PAUSE_RETRY_MS, direct: true });
  logger.info({ job: name, tenantId: data.tenantId }, "Job paused: the school is suspended");
  return true;
};

/* Every attempt is measured; a job that fails its last attempt is reported. With tracing on,
   the attempt is a span in the trace the job was queued in (data._trace, stripped here) */
const instrument = (name, handler, attempts) => (data, info) =>
  traceJob(name, data, info, jobData => attempt(name, handler, attempts, jobData, info));

const attempt = async (name, handler, attempts, data, info) => {
  const start = process.hrtime.bigint();
  if (data?.tenantId && (await setAside(name, data))) return undefined;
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

/* priority (BullMQ): jobs with one wait until no job without a priority is waiting, lower
   numbers first (bulk work behind alerts, AUD-080). The in-process driver ignores it. */
export const defineJob = (name, handler, { attempts = 3, backoffMs = 5000, priority } = {}) => {
  if (definitions.has(name)) throw new Error(`Job "${name}" is already defined`);
  definitions.set(name, { handler: instrument(name, handler, attempts), attempts, backoffMs, priority });
  /* A job defined after start-up has its counters too (startJobs creates the others) */
  if (driver) for (const outcome of ["completed", "retried", "failed"]) jobRuns.inc({ job: name, outcome }, 0);
  return { name, enqueue: (data, options) => enqueue(name, data, options) };
};

/* Recurring job.
   - localTime "HH:MM": once a day per school at that time in the school's own time zone
     (AUD-089). A tick every 15 minutes (TICK below) enqueues it for each school whose local
     time has reached it and has not had today's run yet; a tick missed while no worker ran is
     caught up the same local day. Once per school and local day, also with several workers.
   - cron (UTC) with Redis (BullMQ), everyMs in-process: for work whose time of day does not
     matter to a school (every 15 minutes, hourly, platform housekeeping).
   perTenant (default): each run enqueues the job once for every active school, each in its
   own databases; false: once, with no school (platform-level work). */
export const defineSchedule = (id, { job, everyMs, cron, localTime, data = {}, perTenant = true }) => {
  if (localTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(localTime)) {
    throw new Error(`Schedule "${id}": localTime must be "HH:MM"`);
  }
  if (!perTenant) {
    schedules.set(id, { jobName: job.name, everyMs, cron, data });
    return;
  }
  /* schedule:<id> runs the job for every active school now (cron schedules; for localTime
     schedules an operator's or a test's "run it everywhere now") */
  const fanOut = `schedule:${id}`;
  if (!definitions.has(fanOut)) {
    defineJob(
      fanOut,
      async () => {
        /* Not in schools that have the job's module switched off */
        const module = switchOf({ key: job.name, module: job.name.split(".")[0] });
        for (const school of await listTenantRecords({ status: "ACTIVE" })) {
          if (!moduleOnFor(school, module)) continue;
          await enqueue(job.name, { ...data, tenantId: school.id });
        }
      },
      { attempts: 3 }
    );
  }
  if (localTime) {
    localSchedules.set(id, { jobName: job.name, localTime, data });
    defineLocalTick();
    return;
  }
  schedules.set(id, { jobName: fanOut, everyMs, cron, data: {} });
};

/* ---- Daily schedules at each school's local time ---- */
const localSchedules = new Map();
const TICK = "framework.localSchedules.tick";
/* Runs already claimed by this process: "<schedule>:<school>:<local date>" */
const claimedHere = new Set();

/* -> { date: "YYYY-MM-DD", time: "HH:MM" } in a time zone at `now` */
const localClock = (timeZone, now) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    })
      .formatToParts(now)
      .map(part => [part.type, part.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
};

/* One pass: enqueue every local-time schedule that is due for a school and has not run there
   today. now / only: for tests. -> [{ schedule, tenantId, date }] enqueued */
export const runLocalSchedules = async ({ now = new Date(), only } = {}) => {
  const enqueued = [];
  const today = new Set();
  for (const school of await listTenantRecords({ status: "ACTIVE" })) {
    let timeZone = "UTC";
    try {
      timeZone = (await tenantTimeZone(school.id)) ?? "UTC";
    } catch (error) {
      logger.warn({ err: error, tenantId: school.id }, "School time zone unavailable; using UTC");
    }
    const { date, time } = localClock(timeZone, now);
    for (const [id, schedule] of localSchedules) {
      if (only && !only.includes(id)) continue;
      const claim = `${id}:${school.id}:${date}`;
      today.add(claim);
      if (time < schedule.localTime || claimedHere.has(claim)) continue;
      /* Shared by every worker through Redis: the first to count 1 runs it */
      const { value } = await cache.increment(`schedule:${claim}`, 2 * 24 * 60 * 60);
      claimedHere.add(claim);
      if (value !== 1) continue;
      try {
        await enqueue(
          schedule.jobName,
          { ...schedule.data, tenantId: school.id, localDate: date },
          { jobId: `${id}-${school.id}-${date}`, direct: true }
        );
        enqueued.push({ schedule: id, tenantId: school.id, date });
      } catch (error) {
        /* Not queued: let the next tick try again */
        claimedHere.delete(claim);
        await cache.del(`schedule:${claim}`);
        throw error;
      }
    }
  }
  /* Forget claims of past days */
  for (const claim of claimedHere) if (!today.has(claim)) claimedHere.delete(claim);
  return enqueued;
};

const defineLocalTick = () => {
  if (definitions.has(TICK)) return;
  defineJob(TICK, () => runLocalSchedules(), { attempts: 2 });
  schedules.set(TICK, { jobName: TICK, cron: "*/15 * * * *", everyMs: 15 * 60 * 1000, data: {} });
};

/* The schedules this code defines (BullMQ removes the others from Redis) */
export const scheduleIds = () => [...schedules.keys()];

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
  /* Tracing on: the trace this job is queued in (a request, another job) goes with it */
  const trace = traceCarrier();
  return {
    name,
    data: tenantId || trace ? { ...data, ...(tenantId && { tenantId }), ...(trace && { [TRACE_KEY]: trace }) } : data,
    options
  };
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
  /* Every job's counters exist from start-up: the first failure after a restart is an increase */
  for (const name of definitions.keys()) {
    for (const outcome of ["completed", "retried", "failed"]) jobRuns.inc({ job: name, outcome }, 0);
  }
  /* paused / dropped (suspended or deleted schools) appear when they first happen */
  await refreshQueueCounts();
  countsTimer = setInterval(refreshQueueCounts, 15_000);
  countsTimer.unref();
  /* Tests call relayOutbox() themselves */
  if (!env.isTest) stopRelay = startOutboxRelay(dispatch, { sweepAll: worker });
  logger.info({ driver: driver.name, worker }, "Jobs started");
  return driver;
};

/* deadline (ms since epoch): how long running jobs may take to finish (graceful shutdown) */
export const stopJobs = async ({ deadline } = {}) => {
  clearInterval(countsTimer);
  await stopRelay?.();
  stopRelay = null;
  await driver?.stop({ deadline });
  driver = null;
};

/* Tests: wait until every queued job has finished (in-process driver only) */
export const drainJobs = () => getDriver().drain?.();

export const jobsDriverName = () => driver?.name;
/* Whether the queue's store answers (Redis PING; always true in-process) */
export const jobsQueueUp = async () => {
  if (!driver?.ping) return Boolean(driver);
  try {
    await driver.ping();
    return true;
  } catch {
    return false;
  }
};
export const definedJobNames = () => [...definitions.keys()];
