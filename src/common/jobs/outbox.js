import { eq, inArray, isNull, sql } from "drizzle-orm";
import env from "../config/env.config.js";
import { jobOutbox } from "../database/platform.schema.js";
import { logger } from "../logging/logger.js";
import { counter, gauge } from "../observability/metrics.js";
import { afterCommit, currentTenantId, listTenantRecords, runInTenant, tenantDb } from "../tenancy/context.js";

/* Transactional outbox for background jobs (AUD-011).

   A job queued while a request changes a school's data is not sent to the queue directly: it
   is written to the school's job_outbox table, inside the request's transaction when there is
   one, and handed to the queue once that transaction has committed. So a job exists exactly
   when the change that caused it does, and a queue that is down or slow (Redis) never loses
   it nor holds the request: the row stays and the relay hands it over later.

   - Hand-over: right after the commit, by the process that wrote the row. Rows are written
     "leased" for OUTBOX_LEASE seconds, so the relay leaves them to the writer meanwhile.
   - Relay: every process with jobs started retries the schools where its own hand-over failed
     every few seconds; the process that runs the jobs (the worker, or the API without Redis)
     also sweeps every active school every OUTBOX_SWEEP_SECONDS and once at start-up (a
     process that stopped between commit and hand-over). Rows are claimed with
     FOR UPDATE SKIP LOCKED, so several relays never take the same row.
   - Failed hand-overs back off (5 s, 10 s, 20 s ... at most 15 minutes) and never give up.
   - Observable: school_outbox_relayed_total{outcome}, school_outbox_rows{state="pending"|"stuck"}
     (stuck: older than OUTBOX_STUCK_SECONDS), school_outbox_oldest_pending_seconds, GET /ready,
     and a warning log line per sweep while rows are stuck.
   - "Sent" means the queue accepted the job; from there BullMQ keeps it (Redis is required in
     production). The queue's job id is the caller's jobId or outbox-<row id>, so a row handed
     over twice (the mark-as-sent failed) is still one job.
   Sent rows are purged after OUTBOX_RETENTION_DAYS. */

const LEASE_SECONDS = 30;
const BATCH = 100;
const MAX_BATCHES_PER_SWEEP = 20;
const RETRY_EVERY_MS = 5_000;
const PURGE_EVERY_MS = 60 * 60 * 1000;
/* After the queue fails to take a row, new rows skip the immediate hand-over for a while */
const SKIP_AFTER_FAILURE_MS = 5_000;
let queueDownUntil = 0;

const relayed = counter("outbox_relayed_total", "Outbox rows handed to the job queue, by outcome", ["outcome"]);
for (const outcome of ["sent", "failed", "dropped", "deferred"]) relayed.inc({ outcome }, 0);

/* Latest sweep figures per school: tenantId -> { pending, stuck, oldestSeconds } */
const backlog = new Map();
const totals = () => {
  let pending = 0;
  let stuck = 0;
  let oldestSeconds = 0;
  for (const school of backlog.values()) {
    pending += school.pending;
    stuck += school.stuck;
    oldestSeconds = Math.max(oldestSeconds, school.oldestSeconds);
  }
  return { pending, stuck, oldestSeconds, schoolsWithStuck: [...backlog.values()].filter(s => s.stuck).length };
};
gauge("outbox_rows", "Outbox rows not yet taken by the job queue (as of the last sweep)", () => {
  const { pending, stuck } = totals();
  return [
    { labels: { state: "pending" }, value: pending },
    { labels: { state: "stuck" }, value: stuck }
  ];
});
gauge(
  "outbox_oldest_pending_seconds",
  "Age of the oldest outbox row not yet taken by the queue",
  () => totals().oldestSeconds
);

/* Schools where this process failed to hand rows over: retried every few seconds */
const dirty = new Set();

const errorText = error => String(error?.message ?? error).slice(0, 500);

/* -> the rows' queue options */
const jobOf = row => ({
  name: row.jobName,
  data: row.payload,
  options: {
    jobId: row.jobId ?? `outbox-${row.id}`,
    delayMs: row.runAt ? Math.max(new Date(row.runAt).getTime() - Date.now(), 0) : 0
  }
});

/* Hand rows to the queue and record the outcome (inside the rows' school).
   dispatch(job) -> promise: the queue's add. */
const handOver = async (rows, dispatch, { where }) => {
  const sent = [];
  const dropped = [];
  const failed = [];
  let firstError = null;
  for (const row of rows) {
    /* The queue failed: the rest would only wait for the same timeout one by one */
    if (firstError) {
      failed.push(row.id);
      continue;
    }
    try {
      await dispatch(jobOf(row));
      sent.push(row.id);
      queueDownUntil = 0;
    } catch (error) {
      if (error?.unknownJob) {
        dropped.push(row.id);
        logger.error({ err: error, outboxId: row.id, job: row.jobName }, "Outbox row names no defined job; dropped");
      } else {
        failed.push(row.id);
        firstError = error;
        queueDownUntil = Date.now() + SKIP_AFTER_FAILURE_MS;
      }
    }
  }
  const db = tenantDb();
  if (sent.length) {
    await db
      .update(jobOutbox)
      .set({ sentAt: sql`now()`, lastError: null })
      .where(inArray(jobOutbox.id, sent));
  }
  if (dropped.length) {
    await db
      .update(jobOutbox)
      .set({ sentAt: sql`now()`, lastError: "dropped: no such job is defined" })
      .where(inArray(jobOutbox.id, dropped));
  }
  if (failed.length) {
    await db
      .update(jobOutbox)
      .set({
        attempts: sql`${jobOutbox.attempts} + 1`,
        lastError: errorText(firstError),
        nextAttemptAt: sql`now() + least(interval '5 seconds' * power(2, ${jobOutbox.attempts}), interval '15 minutes')`
      })
      .where(inArray(jobOutbox.id, failed));
    dirty.add(currentTenantId());
    logger.warn(
      { err: firstError, ...where, tenantId: currentTenantId(), rows: failed.length },
      "Job queue did not take outbox rows; the relay retries them"
    );
  }
  relayed.inc({ outcome: "sent" }, sent.length);
  relayed.inc({ outcome: "dropped" }, dropped.length);
  relayed.inc({ outcome: "failed" }, failed.length);
  return { sent: sent.length, failed: failed.length, dropped: dropped.length };
};

/* Write jobs to the current school's outbox (in its open transaction, if any) and hand them
   to the queue after the commit. A hand-over failure is logged and left to the relay: the
   caller's change has committed and its jobs are safe in the table.
   jobs: [{ name, data, options: { delayMs, jobId } }] -> [{ id }] */
export const writeToOutbox = async (jobs, dispatch) => {
  const tenantId = currentTenantId();
  /* The queue failed moments ago: leave the rows to the relay rather than make this request
     wait for the enqueue timeout as well */
  const handNow = Date.now() >= queueDownUntil;
  const rows = [];
  /* A statement takes at most 65,535 parameters */
  for (let i = 0; i < jobs.length; i += 1000) {
    const written = await tenantDb()
      .insert(jobOutbox)
      .values(
        jobs.slice(i, i + 1000).map(({ name, data, options }) => ({
          tenantId,
          jobName: name,
          payload: data,
          runAt: options.delayMs ? new Date(Date.now() + options.delayMs) : null,
          jobId: options.jobId ?? null,
          nextAttemptAt: handNow ? sql`now() + make_interval(secs => ${LEASE_SECONDS})` : sql`now()`
        }))
      )
      .returning();
    rows.push(...written);
  }
  await afterCommit(async () => {
    if (!handNow) {
      dirty.add(tenantId);
      relayed.inc({ outcome: "deferred" }, rows.length);
      return;
    }
    try {
      await handOver(rows, dispatch, { where: { stage: "after-commit" } });
    } catch (error) {
      /* The school's database failed after the commit: the lease runs out and the relay takes them */
      dirty.add(tenantId);
      logger.warn({ err: error, tenantId, rows: rows.length }, "Outbox hand-over failed; the relay retries");
    }
  });
  return rows.map(row => ({ id: row.jobId ?? `outbox-${row.id}`, outboxId: row.id }));
};

/* Inside a school: hand over every due row, then measure what is left (and purge old sent rows) */
const lastPurge = new Map();
export const relaySchool = async (dispatch, { purge = true } = {}) => {
  const db = tenantDb();
  const totalsHere = { sent: 0, failed: 0, dropped: 0 };
  for (let batch = 0; batch < MAX_BATCHES_PER_SWEEP; batch++) {
    const claimed = await db
      .update(jobOutbox)
      .set({ nextAttemptAt: sql`now() + make_interval(secs => ${LEASE_SECONDS})` })
      .where(
        sql`${jobOutbox.id} in (select id from job_outbox where sent_at is null and next_attempt_at <= now()
              order by next_attempt_at limit ${BATCH} for update skip locked)`
      )
      .returning();
    if (!claimed.length) break;
    const outcome = await handOver(claimed, dispatch, { where: { stage: "relay" } });
    for (const key of Object.keys(totalsHere)) totalsHere[key] += outcome[key];
    if (outcome.failed || claimed.length < BATCH) break;
  }

  const [stats] = await db
    .select({
      pending: sql`count(*)::int`,
      stuck: sql`(count(*) filter (where ${jobOutbox.createdAt} < now() - make_interval(secs => ${env.jobs.outboxStuckSeconds})))::int`,
      oldestSeconds: sql`coalesce(extract(epoch from now() - min(${jobOutbox.createdAt})), 0)::float`
    })
    .from(jobOutbox)
    .where(isNull(jobOutbox.sentAt));
  const tenantId = currentTenantId();
  backlog.set(tenantId, stats);
  if (!stats.pending) dirty.delete(tenantId);

  if (purge && Date.now() - (lastPurge.get(tenantId) ?? 0) > PURGE_EVERY_MS) {
    lastPurge.set(tenantId, Date.now());
    await db.execute(
      sql`delete from job_outbox where id in (select id from job_outbox where sent_at < now() - make_interval(days => ${env.jobs.outboxRetentionDays}) limit 5000)`
    );
  }
  return { ...totalsHere, ...stats };
};

/* Every given school (default: every active one), one at a time; a failing school is logged */
export const relayAll = async (dispatch, { tenantIds } = {}) => {
  const ids = tenantIds ?? (await listTenantRecords({ status: "ACTIVE" })).map(school => school.id);
  if (!tenantIds) {
    /* Forget schools that are no longer active */
    for (const tenantId of backlog.keys()) if (!ids.includes(tenantId)) backlog.delete(tenantId);
  }
  for (const tenantId of ids) {
    try {
      await runInTenant(tenantId, () => relaySchool(dispatch));
    } catch (error) {
      logger.warn({ err: error, tenantId }, "Outbox relay failed for a school");
    }
  }
  const now = totals();
  if (!tenantIds && now.stuck) {
    logger.warn(now, "Outbox rows are stuck: the job queue has not taken them (check Redis and the worker)");
  }
  return now;
};

/* The relay loops of a process (jobs started). sweepAll: also sweep every school (the
   process that runs jobs). -> stop() */
export const startOutboxRelay = (dispatch, { sweepAll }) => {
  let running = null;
  const guarded = fn => () => {
    if (running) return;
    running = fn()
      .catch(error => logger.warn({ err: error }, "Outbox relay failed"))
      .finally(() => {
        running = null;
      });
  };
  const timers = [
    setInterval(
      guarded(async () => {
        if (dirty.size) await relayAll(dispatch, { tenantIds: [...dirty] });
      }),
      RETRY_EVERY_MS
    )
  ];
  if (sweepAll) {
    timers.push(
      setInterval(
        guarded(() => relayAll(dispatch)),
        env.jobs.outboxSweepSeconds * 1000
      )
    );
    /* Start-up: whatever a stopped process left behind */
    timers.push(
      setTimeout(
        guarded(() => relayAll(dispatch)),
        RETRY_EVERY_MS
      )
    );
  }
  timers.forEach(timer => timer.unref());
  return async () => {
    timers.forEach(timer => clearTimeout(timer));
    await running;
  };
};

/* For GET /ready and tests: the backlog as of the last sweep */
export const outboxBacklog = () => totals();

/* Tests: rows of the current school that the queue has not taken */
export const pendingOutboxRows = () => tenantDb().select().from(jobOutbox).where(isNull(jobOutbox.sentAt));

export const outboxRowById = async id => (await tenantDb().select().from(jobOutbox).where(eq(jobOutbox.id, id)))[0];
