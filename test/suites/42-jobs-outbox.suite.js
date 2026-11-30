import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { h, request, settleJobs } from "../helpers/harness.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

/* A production environment every start-up check accepts; tests take one setting away */
export const productionEnv = (overrides = {}) => {
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    PORT: "1",
    DATABASE_URL: "postgres://x@127.0.0.1:1/x",
    MONGO_URI: "mongodb://127.0.0.1:1/x",
    REDIS_URL: "redis://127.0.0.1:1",
    JWT_SECRET: "a".repeat(64),
    DATA_ENCRYPTION_KEY: "b".repeat(64),
    APP_URL: "https://api.school.example",
    WEB_APP_URL: "https://app.school.example",
    ALLOWED_ORIGINS: "https://app.school.example",
    TRUST_PROXY_HOPS: "1",
    STORAGE_DRIVER: "s3",
    S3_BUCKET: "school-files",
    EMAIL_DRIVER: "smtp",
    SMTP_URL: "smtp://mail.example:587",
    SMS_DRIVER: "http",
    SMS_HTTP_URL: "https://sms.example/send",
    PG_CONNECTION_TIMEOUT_MS: "500",
    ...overrides
  };
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete env[key];
  return env;
};

/* Run a process entry point (src/server.js, src/worker.js) and collect its exit and output */
export const startProcess = (entry, env, { timeoutMs = 20_000 } = {}) =>
  new Promise(resolve => {
    execFile(
      process.execPath,
      [path.join(ROOT, entry)],
      { cwd: os.tmpdir(), env, timeout: timeoutMs },
      (error, stdout, stderr) => resolve({ code: error ? (error.code ?? error.signal) : 0, output: stdout + stderr })
    );
  });

const jobs = () => h.modules.jobs;
const runs = [];
let defined = false;
const defineProbe = () => {
  if (defined) return;
  defined = true;
  jobs().defineJob("test.outbox.probe", async data => {
    runs.push(data.mark);
  });
};
const outboxRows = async where =>
  (await h.pool.query(`SELECT * FROM job_outbox WHERE payload->>'mark' = $1`, [where])).rows;

describe("jobs: Redis is required in production (AUD-011)", () => {
  it("the API refuses to start in production without REDIS_URL", async () => {
    const run = await startProcess("src/server.js", productionEnv({ REDIS_URL: undefined }));
    assert.notEqual(run.code, 0);
    assert.match(run.output, /Refusing to start the API in production/);
    assert.match(run.output, /REDIS_URL is required/);
  });

  it("the worker refuses too, and a complete production configuration passes the check", async () => {
    const worker = await startProcess("src/worker.js", productionEnv({ REDIS_URL: undefined }));
    assert.notEqual(worker.code, 0);
    const complete = await startProcess("src/server.js", productionEnv());
    /* It gets past the configuration check and fails on the unreachable database instead */
    assert.doesNotMatch(complete.output, /Refusing to start/);
  });
});

describe("jobs: transactional outbox (AUD-011)", () => {
  it("a job queued by a request is written to the school's outbox, handed over after the commit and run", async () => {
    defineProbe();
    await h.inSchool(() => jobs().enqueue("test.outbox.probe", { mark: "plain" }));
    await settleJobs();
    assert.deepEqual(runs.splice(0), ["plain"]);
    const [row] = await outboxRows("plain");
    assert.ok(row.sent_at, "marked as taken by the queue");
    assert.equal(row.attempts, 0);
    assert.equal(row.tenant_id, h.tenant.id);
  });

  it("inside a transaction the job exists only if it commits, and is handed over after the commit", async () => {
    defineProbe();
    const { transaction } = await import("../../src/common/database/postgres.js");
    await h.inSchool(() =>
      transaction(async () => {
        await jobs().enqueue("test.outbox.probe", { mark: "committed" });
        /* Not before the commit */
        assert.equal(runs.length, 0);
      })
    );
    await assert.rejects(
      h.inSchool(() =>
        transaction(async () => {
          await jobs().enqueue("test.outbox.probe", { mark: "rolled-back" });
          throw new Error("the change failed");
        })
      ),
      /the change failed/
    );
    /* A savepoint that rolls back drops its own jobs; the transaction around it keeps its */
    await h.inSchool(() =>
      transaction(async () => {
        await jobs().enqueue("test.outbox.probe", { mark: "outer" });
        await transaction(async () => {
          await jobs().enqueue("test.outbox.probe", { mark: "savepoint" });
          throw new Error("inner failed");
        }).catch(() => {});
      })
    );
    await settleJobs();
    assert.deepEqual(runs.splice(0).sort(), ["committed", "outer"]);
    assert.equal((await outboxRows("rolled-back")).length, 0);
    assert.equal((await outboxRows("savepoint")).length, 0);
  });

  it("a queue that does not take the job leaves the row, the request goes on, and the relay delivers it once", async () => {
    defineProbe();
    await jobs().stopJobs();
    try {
      /* The queue is gone (as when Redis is down): the write still succeeds */
      await h.inSchool(() => jobs().enqueue("test.outbox.probe", { mark: "queue-down" }));
    } finally {
      await jobs().startJobs();
    }
    let [row] = await outboxRows("queue-down");
    assert.equal(row.sent_at, null);
    assert.equal(row.attempts, 1);
    assert.match(row.last_error, /Jobs not started/);
    assert.ok(new Date(row.next_attempt_at) > new Date(), "backs off before the next attempt");

    /* Not due yet: the relay leaves it */
    await jobs().relayOutbox({ tenantIds: [h.tenant.id] });
    assert.equal((await outboxRows("queue-down"))[0].sent_at, null);

    await h.pool.query(`UPDATE job_outbox SET next_attempt_at = now() WHERE id = $1`, [row.id]);
    const backlog = await jobs().relayOutbox({ tenantIds: [h.tenant.id] });
    await settleJobs();
    assert.deepEqual(runs.splice(0), ["queue-down"]);
    [row] = await outboxRows("queue-down");
    assert.ok(row.sent_at);
    assert.equal(backlog.pending, 0);

    /* Handed over again (the mark-as-sent was lost): the same job id, so it does not run twice */
    await h.pool.query(`UPDATE job_outbox SET sent_at = NULL, next_attempt_at = now() WHERE id = $1`, [row.id]);
    await jobs().relayOutbox({ tenantIds: [h.tenant.id] });
    await settleJobs();
    assert.deepEqual(runs.splice(0), []);
  });

  it("counts relayed rows, and shows rows the queue has not taken as pending and, when old, stuck", async () => {
    defineProbe();
    const { rows } = await h.pool.query(
      `INSERT INTO job_outbox (tenant_id, job_name, payload, next_attempt_at, created_at)
       VALUES ($1, 'test.outbox.probe', '{"mark":"stuck"}', now() + interval '1 hour', now() - interval '1 hour')
       RETURNING id`,
      [h.tenant.id]
    );
    const backlog = await jobs().relayOutbox({ tenantIds: [h.tenant.id] });
    assert.equal(backlog.pending, 1);
    assert.equal(backlog.stuck, 1);
    assert.ok(backlog.oldestSeconds >= 3500);
    const metrics = await request("GET", "/metrics", { as: "test-metrics-token" });
    const text = metrics.buffer.toString();
    assert.match(text, /school_outbox_rows\{state="stuck"\} 1/);
    assert.match(text, /school_outbox_relayed_total\{outcome="failed"\} [1-9]/);
    assert.match(text, /school_outbox_relayed_total\{outcome="sent"\} [1-9]/);

    await h.pool.query(`UPDATE job_outbox SET next_attempt_at = now() WHERE id = $1`, [rows[0].id]);
    assert.equal((await jobs().relayOutbox({ tenantIds: [h.tenant.id] })).stuck, 0);
    await settleJobs();
    assert.deepEqual(runs.splice(0), ["stuck"]);
  });

  it("drops a row whose job no longer exists instead of retrying it for ever", async () => {
    const { rows } = await h.pool.query(
      `INSERT INTO job_outbox (tenant_id, job_name, payload) VALUES ($1, 'test.outbox.removedJob', '{}') RETURNING id`,
      [h.tenant.id]
    );
    await jobs().relayOutbox({ tenantIds: [h.tenant.id] });
    const [row] = (await h.pool.query(`SELECT * FROM job_outbox WHERE id = $1`, [rows[0].id])).rows;
    assert.ok(row.sent_at);
    assert.match(row.last_error, /dropped/);
  });

  it("jobs queued by a job handler go to the queue directly (the handler's own retry covers them)", async () => {
    defineProbe();
    if (!jobs().definedJobNames().includes("test.outbox.parent")) {
      jobs().defineJob("test.outbox.parent", () => jobs().enqueue("test.outbox.probe", { mark: "from-job" }));
    }
    await h.inSchool(() => jobs().enqueue("test.outbox.parent", {}));
    await settleJobs();
    assert.deepEqual(runs.splice(0), ["from-job"]);
    assert.equal((await outboxRows("from-job")).length, 0);
  });
});

describe("jobs: in-process driver retries back off for the declared time (AUD-011)", () => {
  it("a failing job with backoffMs 200 is retried 200 ms later, then 400 ms later", async () => {
    const { createMemoryDriver } = await import("../../src/common/jobs/memory.driver.js");
    const driver = createMemoryDriver();
    const attempts = [];
    const start = Date.now();
    const definition = {
      attempts: 3,
      backoffMs: 200,
      handler: async (data, { attempt }) => {
        attempts.push(Date.now() - start);
        if (attempt < 3) throw new Error("provider down");
      }
    };
    await driver.startWorker(new Map([["probe", definition]]), new Map(), { logger: { error() {}, info() {} } });
    await driver.add("probe", {}, { definition });
    await new Promise(resolve => setTimeout(resolve, 900));
    await driver.stop();
    assert.equal(attempts.length, 3);
    assert.ok(attempts[1] - attempts[0] >= 190, `second attempt ${attempts[1] - attempts[0]} ms after the first`);
    assert.ok(attempts[2] - attempts[1] >= 390, `third attempt ${attempts[2] - attempts[1]} ms after the second`);
  });
});

describe("jobs: delays longer than a 32-bit timer (AUD-010)", () => {
  it("the in-process driver does not run a job delayed 30 days early", async () => {
    const { createMemoryDriver } = await import("../../src/common/jobs/memory.driver.js");
    const driver = createMemoryDriver();
    const warnings = [];
    const onWarning = warning => warnings.push(warning.name);
    process.on("warning", onWarning);
    let ran = 0;
    const definition = { attempts: 1, backoffMs: 10, handler: async () => ran++ };
    try {
      await driver.startWorker(new Map([["probe", definition]]), new Map(), { logger: { error() {}, info() {} } });
      await driver.add("probe", {}, { definition, delayMs: 30 * 24 * 60 * 60 * 1000 });
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(ran, 0);
      assert.ok(!warnings.includes("TimeoutOverflowWarning"), "no timer above 2^31-1 ms");
      /* Not due, so it does not hold up drain() either */
      await driver.drain();
    } finally {
      process.off("warning", onWarning);
      await driver.stop();
    }
  });

  it("an announcement scheduled 30 days ahead stays SCHEDULED", async () => {
    const C = "/api/v1/communication";
    const draft = await request("POST", `${C}/announcements`, {
      body: { title: "Sports day", body: "Next month", audience: { roles: ["STAFF"] } }
    });
    assert.equal(draft.status, 201);
    const publishAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const scheduled = await request("POST", `${C}/announcements/${draft.body.data.id}/publication`, {
      body: { publishAt }
    });
    assert.equal(scheduled.status, 200);
    await settleJobs();
    const after = await request("GET", `${C}/announcements/${draft.body.data.id}`);
    assert.equal(after.body.data.status, "SCHEDULED");
    assert.ok(!after.body.data.recipientCount);
  });

  it("the fan-out refuses to publish before publishAt and puts the job back (any driver)", async () => {
    const { announcementService } =
      await import("../../src/modules/communication/announcements/services/announcement.service.js");
    const C = "/api/v1/communication";
    const draft = await request("POST", `${C}/announcements`, {
      body: { title: "Early", body: "Not yet", audience: { roles: ["STAFF"] } }
    });
    const publishAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    await request("POST", `${C}/announcements/${draft.body.data.id}/publication`, { body: { publishAt } });
    /* As a driver that ignored the delay would: run the job now */
    await h.inSchool(() =>
      announcementService.fanOut({ tenantId: h.tenant.id, announcementId: draft.body.data.id, publishAt })
    );
    await settleJobs();
    const after = await request("GET", `${C}/announcements/${draft.body.data.id}`);
    assert.equal(after.body.data.status, "SCHEDULED");
  });
});

describe("jobs and cache: an unreachable Redis fails fast and degrades (AUD-071)", () => {
  it("a request that queues a job answers within seconds and the outbox keeps the job until Redis is back", async () => {
    defineProbe();
    const C = "/api/v1/communication";
    const draft = await request("POST", `${C}/announcements`, {
      body: { title: "While Redis is down", body: "Kept", audience: { roles: ["STAFF"] } }
    });
    await jobs().stopJobs();
    let first;
    let second;
    try {
      await jobs().startJobs({ redisUrl: "redis://127.0.0.1:1", worker: false, queueName: "test-redis-down" });
      let started = Date.now();
      const publishAt = new Date(Date.now() + 3_600_000).toISOString();
      first = await request("POST", `${C}/announcements/${draft.body.data.id}/publication`, { body: { publishAt } });
      first.ms = Date.now() - started;
      started = Date.now();
      await h.inSchool(() => jobs().enqueue("test.outbox.probe", { mark: "redis-down" }));
      second = Date.now() - started;
    } finally {
      await jobs().stopJobs();
      await jobs().startJobs();
    }
    /* Saved, not hanging: the enqueue gave up after JOBS_ENQUEUE_TIMEOUT_MS (2 s) */
    assert.equal(first.status, 200);
    assert.ok(first.ms < 4500, `answered in ${first.ms} ms`);
    /* Right after a failure the next request does not wait for the timeout again */
    assert.ok(second < 1000, `second enqueue took ${second} ms`);

    const { rows } = await h.pool.query(
      `SELECT * FROM job_outbox WHERE sent_at IS NULL AND (payload->>'mark' = 'redis-down' OR payload->>'announcementId' = $1)`,
      [draft.body.data.id]
    );
    assert.equal(rows.length, 2);
    assert.match(rows.find(r => r.attempts === 1).last_error, /did not answer within/);

    await h.pool.query(`UPDATE job_outbox SET next_attempt_at = now() WHERE sent_at IS NULL`);
    await jobs().relayOutbox({ tenantIds: [h.tenant.id] });
    await settleJobs();
    assert.deepEqual(runs.splice(0), ["redis-down"]);
  });

  it("the cache degrades (reads miss, counters stay per process), revocation answers 503, /ready reports Redis", async () => {
    const cacheModule = await import("../../src/common/cache/cache.js");
    const failing = await cacheModule.createRedisStore("redis://127.0.0.1:1", { commandTimeoutMs: 300 });
    const previous = cacheModule.swapCacheStore(failing);
    try {
      const started = Date.now();
      assert.equal(await cacheModule.cache.wrap("test:degrade", 60, async () => 42), 42);
      assert.equal((await cacheModule.cache.increment("test:degrade:count", 60)).value, 1);
      assert.equal((await cacheModule.cache.increment("test:degrade:count", 60)).value, 2);
      assert.ok(Date.now() - started < 3000, "bounded by the command timeout");

      /* Revocation markers never degrade silently (a request then checks the session's own row
         instead: 44-shared-state.suite.js) */
      const { isRevoked, revokeSession } = await import("../../src/common/auth/revocation.js");
      await assert.rejects(isRevoked({ sid: "s", userId: "u", iatMs: Date.now() }), { status: 503 });
      await assert.rejects(revokeSession("s"), { status: 503 });

      const ready = await request("GET", "/ready", { as: null });
      assert.equal(ready.status, 200);
      assert.equal(ready.body.data.redis, false);
      assert.ok("outbox" in ready.body.data.jobs);
      const metrics = (await request("GET", "/metrics", { as: "test-metrics-token" })).buffer.toString();
      assert.match(metrics, /school_redis_up 0/);
      assert.match(metrics, /school_cache_errors_total\{op="get"\} [1-9]/);
    } finally {
      cacheModule.swapCacheStore(previous);
      await failing.quit();
    }
  });
});
