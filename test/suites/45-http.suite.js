import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { describe, it } from "node:test";
import express from "express";
import { h, request, tokenFor } from "../helpers/harness.js";

/* A small app with the API's limiter layout and small limits */
const limitedApp = async ({ anonymous, perUser }) => {
  const { anonymousRateLimit, userRateLimit } = await import("../../src/common/http/security.js");
  const jwt = (await import("jsonwebtoken")).default;
  const app = express();
  app.get("/health", (req, res) => res.json({ ok: true }));
  app.use(anonymousRateLimit({ limit: anonymous, name: `test-anon-${randomUUID()}` }));
  app.get("/public", (req, res) => res.json({ ok: true }));
  /* Stands in for authenticate */
  const signedIn = (req, res, next) => {
    const payload = jwt.verify(req.headers.authorization.slice(7), "test-secret");
    req.context = { tenantId: payload.tenantId, userId: payload.userId };
    next();
  };
  app.get("/api", signedIn, userRateLimit({ limit: perUser, name: `test-user-${randomUUID()}` }), (req, res) =>
    res.json({ ok: true })
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = (path, token) =>
    fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }).then(res => res.status);
  return { server, hit };
};

describe("http: rate limits fit a school office behind one IP (AUD-008)", () => {
  it("counts signed-in requests per user, not per IP: thirty colleagues on one address are not throttled", async () => {
    const { server, hit } = await limitedApp({ anonymous: 20, perUser: 40 });
    try {
      /* Thirty users, one IP, each loading three pages (12 calls each), more than the per-IP limit */
      const users = Array.from({ length: 30 }, () => tokenFor(randomUUID(), "TEACHER"));
      const statuses = [];
      for (let call = 0; call < 36; call++) {
        statuses.push(...(await Promise.all(users.map(token => hit("/api", token)))));
      }
      assert.ok(
        statuses.every(status => status === 200),
        `got ${statuses.filter(s => s !== 200).length} refusals`
      );
      /* One person over their own limit is refused */
      const busy = users[0];
      const more = [];
      for (let call = 0; call < 6; call++) more.push(await hit("/api", busy));
      assert.ok(more.includes(429));
      /* ... and nobody else is */
      assert.equal(await hit("/api", users[1]), 200);
    } finally {
      server.close();
    }
  });

  it("limits requests without a valid token per IP, and never the health check", async () => {
    const { server, hit } = await limitedApp({ anonymous: 20, perUser: 40 });
    try {
      const anonymous = [];
      for (let call = 0; call < 25; call++) anonymous.push(await hit("/public"));
      assert.equal(anonymous.filter(s => s === 429).length, 5);
      /* A forged token is not a way around the per-IP limit */
      assert.equal(await hit("/public", "forged.token.value"), 429);
      for (let call = 0; call < 30; call++) assert.equal(await hit("/health"), 200);
    } finally {
      server.close();
    }
  });

  it("the API's probes and metrics are mounted before every limiter", async () => {
    for (const path of ["/health", "/ready"]) {
      const res = await request("GET", path, { as: null });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("ratelimit"), null, `${path} is not rate-limited`);
    }
    const metrics = await request("GET", "/metrics", { as: "test-metrics-token" });
    assert.equal(metrics.headers.get("ratelimit"), null);
    /* Signed-in API calls carry the per-user limit's headers */
    const api = await request("GET", "/api/v1/me/notifications/unread-count");
    assert.match(api.headers.get("ratelimit-policy") ?? "", /100000/);
    assert.equal(h.tenant.id.length, 36);
  });
});

describe("http: graceful shutdown (AUD-073)", () => {
  const appWithSlowRoute = async slowMs => {
    const { isDraining, trackRequests } = await import("../../src/common/http/lifecycle.js");
    const app = express();
    app.use(trackRequests);
    app.get("/ready", (req, res) => res.status(isDraining() ? 503 : 200).end());
    app.get("/slow", (req, res) => setTimeout(() => res.json({ done: true }), slowMs));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    return { server, url: path => `http://127.0.0.1:${server.address().port}${path}` };
  };
  const quietLog = lines => ({
    info: (data, msg) => lines.push(msg ?? data),
    error: (data, msg) => lines.push(msg ?? data)
  });

  it("answers 503 on readiness while draining, finishes the request in flight, stops work, exits 0", async () => {
    const { gracefulShutdown, resetLifecycleForTests } = await import("../../src/common/http/lifecycle.js");
    const { server, url } = await appWithSlowRoute(1200);
    const lines = [];
    let exitCode = null;
    let stoppedWith = null;
    try {
      const slow = fetch(url("/slow")).then(async res => ({ status: res.status, body: await res.json() }));
      await new Promise(resolve => setTimeout(resolve, 100));
      const shutdown = gracefulShutdown({
        server,
        stop: async options => {
          stoppedWith = options;
        },
        timeoutMs: 5000,
        readinessDelayMs: 300,
        log: quietLog(lines),
        exit: code => {
          exitCode = code;
        }
      });
      const done = shutdown("SIGTERM");
      /* During the readiness delay the balancer is told to stop sending traffic */
      assert.equal((await fetch(url("/ready"))).status, 503);
      assert.deepEqual(await slow, { status: 200, body: { done: true } });
      await done;
      assert.equal(exitCode, 0);
      assert.ok(stoppedWith.deadline > Date.now(), "background work gets the time that is left");
      assert.ok(lines.includes("Shutdown complete"));
    } finally {
      resetLifecycleForTests();
      server.close();
    }
  });

  it("logs and exits 1 when work is still in flight at the timeout", async () => {
    const { gracefulShutdown, resetLifecycleForTests } = await import("../../src/common/http/lifecycle.js");
    const { server, url } = await appWithSlowRoute(3000);
    const lines = [];
    let exitCode = null;
    try {
      fetch(url("/slow")).catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 100));
      gracefulShutdown({
        server,
        stop: async () => {},
        timeoutMs: 600,
        readinessDelayMs: 50,
        log: quietLog(lines),
        exit: code => {
          exitCode ??= code;
        }
      })("SIGTERM");
      await new Promise(resolve => setTimeout(resolve, 900));
      assert.equal(exitCode, 1);
      assert.ok(lines.includes("Shutdown timed out with work in flight; exiting"));
    } finally {
      resetLifecycleForTests();
      server.closeAllConnections();
      server.close();
    }
  });

  it("in-process jobs: a running job finishes before stop() returns; queued ones are counted as dropped", async () => {
    const { createMemoryDriver } = await import("../../src/common/jobs/memory.driver.js");
    const driver = createMemoryDriver();
    const warnings = [];
    let finished = false;
    const definition = {
      attempts: 1,
      backoffMs: 10,
      handler: async () => {
        await new Promise(resolve => setTimeout(resolve, 300));
        finished = true;
      }
    };
    await driver.startWorker(new Map([["slow", definition]]), new Map(), {
      logger: { info() {}, error() {}, warn: (data, msg) => warnings.push({ data, msg }) }
    });
    await driver.add("slow", {}, { definition });
    await driver.add("slow", {}, { definition, delayMs: 60_000 });
    await new Promise(resolve => setTimeout(resolve, 50));
    await driver.stop({ deadline: Date.now() + 2000 });
    assert.equal(finished, true);
    assert.equal(warnings[0].data.dropped, 1);
  });
});

describe("http: the real API process drains on SIGTERM (AUD-073)", () => {
  it("answers 503 on /ready after SIGTERM, then exits 0", async () => {
    const { spawn } = await import("node:child_process");
    const net = await import("node:net");
    const port = await new Promise(resolve => {
      const probe = net.createServer().listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address();
        probe.close(() => resolve(free));
      });
    });
    const child = spawn(process.execPath, ["src/server.js"], {
      cwd: path.resolve(import.meta.dirname, "../.."),
      env: { ...process.env, PORT: String(port), SHUTDOWN_READINESS_DELAY_MS: "1500", SHUTDOWN_TIMEOUT_MS: "8000" },
      stdio: "ignore"
    });
    const exited = new Promise(resolve => child.once("exit", code => resolve(code)));
    const base = `http://127.0.0.1:${port}`;
    try {
      const until = Date.now() + 30_000;
      while (Date.now() < until) {
        const ok = await fetch(`${base}/ready`).then(
          res => res.status === 200,
          () => false
        );
        if (ok) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal((await fetch(`${base}/ready`)).status, 200);
      child.kill("SIGTERM");
      await new Promise(resolve => setTimeout(resolve, 300));
      const draining = await fetch(`${base}/ready`);
      assert.equal(draining.status, 503);
      assert.equal((await draining.json()).data.draining, true);
      assert.equal(await exited, 0);
    } finally {
      child.kill("SIGKILL");
    }
  });
});

describe("monitoring: what alerts need is there from start-up (AUD-074)", () => {
  const scrape = async () => (await request("GET", "/metrics", { as: "test-metrics-token" })).buffer.toString();

  it("pre-creates every job's failure counter, the unexpected-error counters and the queue depth", async () => {
    const text = await scrape();
    /* A job that has not run since start-up still has its series, at 0 */
    assert.match(text, /school_jobs_total\{job="framework\.localSchedules\.tick",outcome="failed"\} 0/);
    for (const name of h.modules.jobs.definedJobNames()) {
      assert.ok(text.includes(`school_jobs_total{job="${name}",outcome="failed"}`), `${name} has a failure series`);
    }
    for (const source of ["http", "job", "process"]) {
      assert.match(text, new RegExp(`school_unexpected_errors_total\\{source="${source}"\\} \\d+`));
    }
    assert.match(text, /school_jobs_queue\{state="waiting"\} \d+/);
    /* Probes are labelled by their own path, not "unmatched" */
    await request("GET", "/health", { as: null });
    assert.match(await scrape(), /school_http_requests_total\{method="GET",route="\/health",status="200"\} \d+/);
  });

  it("every school_* metric an alert rule uses exists", async () => {
    const fs = await import("node:fs");
    const rules = fs.readFileSync(path.resolve(import.meta.dirname, "../../ops/prometheus/alerts.yml"), "utf8");
    const used = new Set(
      [...rules.matchAll(/\b(school_[a-z0-9_]+)/g)].map(m => m[1].replace(/_(bucket|sum|count)$/, ""))
    );
    /* Written by the backup job's textfile collector (scripts/backup.js), not by the API */
    const external = new Set(["school_backup_last_success_timestamp_seconds"]);
    const text = await scrape();
    const missing = [...used].filter(name => !external.has(name) && !text.includes(`# TYPE ${name} `));
    assert.deepEqual(missing, []);
  });

  it("the worker's probe listener serves metrics (with the token), health and readiness", async () => {
    const { startProbeServer } = await import("../../src/common/observability/probeServer.js");
    let ready = true;
    const server = await startProbeServer({ port: 0, host: "127.0.0.1", ready: async () => ({ ready, redis: ready }) });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      assert.equal((await fetch(`${base}/health`)).status, 200);
      assert.equal((await fetch(`${base}/ready`)).status, 200);
      ready = false;
      assert.equal((await fetch(`${base}/ready`)).status, 503);
      assert.equal((await fetch(`${base}/metrics`)).status, 404);
      const metrics = await fetch(`${base}/metrics`, { headers: { authorization: "Bearer test-metrics-token" } });
      assert.equal(metrics.status, 200);
      assert.match(await metrics.text(), /# TYPE school_jobs_total counter/);
    } finally {
      server.close();
    }
  });
});
