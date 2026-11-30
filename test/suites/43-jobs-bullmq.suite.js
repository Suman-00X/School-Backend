import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { h } from "../helpers/harness.js";

/* The production job path (BullMQ on Redis), against a real Redis server. Runs when
   TEST_REDIS_URL is set (CI: a redis service container, see .github/workflows/ci.yml; locally:
   redis-server --port 6391 --save "" --appendonly no, then
   TEST_REDIS_URL=redis://127.0.0.1:6391 npm test). Each run uses its own queue names. */
const REDIS = process.env.TEST_REDIS_URL;
const skip = REDIS ? false : "TEST_REDIS_URL is not set";

const quiet = { error() {}, warn() {}, info() {} };
const waitFor = async (check, { timeoutMs = 10_000, what = "condition" } = {}) => {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
};

/* A BullMQ driver on its own queue with the given job definitions */
const driverWith = async (definitions, schedules = new Map()) => {
  const { createBullDriver } = await import("../../src/common/jobs/bullmq.driver.js");
  const driver = createBullDriver(REDIS, { queueName: `test-${randomUUID()}` });
  await driver.startWorker(new Map(Object.entries(definitions)), schedules, { logger: quiet, runSchedules: true });
  return driver;
};

describe("jobs: BullMQ driver on a real Redis (AUD-011)", { skip }, () => {
  it("runs an enqueued job in the worker", async () => {
    const seen = [];
    const definition = { attempts: 1, backoffMs: 10, handler: async data => seen.push(data.n) };
    const driver = await driverWith({ probe: definition });
    try {
      await driver.add("probe", { n: 1 }, { definition });
      await waitFor(() => seen.length === 1, { what: "the job" });
      assert.deepEqual(seen, [1]);
    } finally {
      await driver.stop();
    }
  });

  it("holds a delayed job until it is due", async () => {
    const ranAt = [];
    const definition = { attempts: 1, backoffMs: 10, handler: async () => ranAt.push(Date.now()) };
    const driver = await driverWith({ probe: definition });
    try {
      const queuedAt = Date.now();
      await driver.add("probe", {}, { definition, delayMs: 1200 });
      await waitFor(() => ranAt.length === 1, { what: "the delayed job" });
      assert.ok(ranAt[0] - queuedAt >= 1150, `ran ${ranAt[0] - queuedAt} ms after it was queued`);
    } finally {
      await driver.stop();
    }
  });

  it("retries a failing job with exponential back-off, then gives up after its attempts", async () => {
    const attempts = [];
    const definition = {
      attempts: 3,
      backoffMs: 300,
      handler: async (data, { attempt }) => {
        attempts.push({ attempt, at: Date.now() });
        throw new Error("provider down");
      }
    };
    const driver = await driverWith({ probe: definition });
    try {
      await driver.add("probe", {}, { definition });
      await waitFor(() => attempts.length === 3, { what: "three attempts" });
      await new Promise(resolve => setTimeout(resolve, 800));
      assert.deepEqual(
        attempts.map(a => a.attempt),
        [1, 2, 3]
      );
      assert.ok(attempts[1].at - attempts[0].at >= 280, "second attempt after the back-off");
      assert.ok(attempts[2].at - attempts[1].at >= 580, "third attempt after twice the back-off");
    } finally {
      await driver.stop();
    }
  });

  it("de-duplicates a job id", async () => {
    const seen = [];
    const definition = { attempts: 1, backoffMs: 10, handler: async data => seen.push(data.n) };
    const driver = await driverWith({ probe: definition });
    try {
      await driver.add("probe", { n: 1 }, { definition, jobId: "same-id" });
      await driver.add("probe", { n: 2 }, { definition, jobId: "same-id" });
      await waitFor(() => seen.length >= 1, { what: "the job" });
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.deepEqual(seen, [1]);
    } finally {
      await driver.stop();
    }
  });

  it("runs a schedule repeatedly", async () => {
    const ticks = [];
    const definition = { attempts: 1, backoffMs: 10, handler: async () => ticks.push(Date.now()) };
    const driver = await driverWith(
      { tick: definition },
      new Map([["test.tick", { jobName: "tick", everyMs: 300, data: {} }]])
    );
    try {
      await waitFor(() => ticks.length >= 3, { what: "three schedule runs" });
    } finally {
      await driver.stop();
    }
  });

  it("registers cron schedules in UTC and removes schedules the code no longer defines (AUD-089)", async () => {
    const { createBullDriver } = await import("../../src/common/jobs/bullmq.driver.js");
    const { Queue } = await import("bullmq");
    const queueName = `test-${randomUUID()}`;
    const definition = { attempts: 1, backoffMs: 10, handler: async () => {} };
    const definitions = new Map([["tick", definition]]);
    const first = createBullDriver(REDIS, { queueName });
    await first.startWorker(
      definitions,
      new Map([
        ["kept", { jobName: "tick", cron: "0 3 * * *", data: {} }],
        ["renamed-away", { jobName: "tick", cron: "0 4 * * *", data: {} }]
      ]),
      { logger: quiet, runSchedules: true }
    );
    await first.stop();
    /* The next release defines only one of them */
    const second = createBullDriver(REDIS, { queueName });
    await second.startWorker(definitions, new Map([["kept", { jobName: "tick", cron: "0 3 * * *", data: {} }]]), {
      logger: quiet,
      runSchedules: true
    });
    const queue = new Queue(queueName, { connection: { url: REDIS } });
    try {
      const schedulers = await queue.getJobSchedulers();
      assert.deepEqual(
        schedulers.map(s => s.key),
        ["kept"]
      );
      assert.equal(schedulers[0].tz, "UTC");
    } finally {
      await queue.close();
      await second.stop();
    }
  });

  it("relays the school's outbox through BullMQ: a job queued by a request runs in the worker", async () => {
    const jobs = h.modules.jobs;
    const seen = [];
    if (!jobs.definedJobNames().includes("test.bullmq.probe")) {
      jobs.defineJob("test.bullmq.probe", async data => seen.push(data.mark));
    }
    await jobs.stopJobs();
    try {
      await jobs.startJobs({ redisUrl: REDIS, queueName: `test-${randomUUID()}` });
      assert.equal(jobs.jobsDriverName(), "bullmq");
      await h.inSchool(() => jobs.enqueue("test.bullmq.probe", { mark: "via-outbox" }));
      await waitFor(() => seen.length === 1, { what: "the relayed job" });
      const { rows } = await h.pool.query(`SELECT sent_at FROM job_outbox WHERE payload->>'mark' = 'via-outbox'`);
      assert.ok(rows[0].sent_at);

      /* A row left behind (the API stopped between commit and hand-over) is relayed by the sweep */
      await h.pool.query(
        `INSERT INTO job_outbox (tenant_id, job_name, payload) VALUES ($1, 'test.bullmq.probe', '{"mark":"left-behind"}')`,
        [h.tenant.id]
      );
      await jobs.relayOutbox();
      await waitFor(() => seen.includes("left-behind"), { what: "the swept job" });
    } finally {
      await jobs.stopJobs();
      await jobs.startJobs();
    }
  });

  it("the worker process serves its probes and metrics, and stops cleanly on SIGTERM (AUD-073, AUD-074)", async () => {
    const { spawn } = await import("node:child_process");
    const net = await import("node:net");
    const path = await import("node:path");
    const port = await new Promise(resolve => {
      const probe = net.createServer().listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address();
        probe.close(() => resolve(free));
      });
    });
    const child = spawn(process.execPath, ["src/worker.js"], {
      cwd: path.resolve(import.meta.dirname, "../.."),
      env: { ...process.env, REDIS_URL: REDIS, WORKER_METRICS_PORT: String(port), SHUTDOWN_TIMEOUT_MS: "5000" },
      stdio: "ignore"
    });
    const exited = new Promise(resolve => child.once("exit", code => resolve(code)));
    const base = `http://127.0.0.1:${port}`;
    try {
      await waitFor(
        () =>
          fetch(`${base}/ready`).then(
            res => res.status === 200,
            () => false
          ),
        {
          timeoutMs: 30_000,
          what: "the worker's readiness"
        }
      );
      const metrics = await fetch(`${base}/metrics`, { headers: { authorization: "Bearer test-metrics-token" } });
      assert.match(await metrics.text(), /school_jobs_total\{job="finance\.applyLateFees",outcome="failed"\} 0/);
      child.kill("SIGTERM");
      assert.equal(await exited, 0);
    } finally {
      child.kill("SIGKILL");
    }
  });
});
