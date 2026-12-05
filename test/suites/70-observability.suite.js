import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import { describe, it } from "node:test";
import { h, tokenFor } from "../helpers/harness.js";
import { productionEnv, startProcess } from "../helpers/processes.js";

/* OpenTelemetry tracing (AR-CQO-1). The API runs as a child process (test/helpers/tracing-child.js)
   on the test databases, because the instrumentations must hook express, pg and mongodb before
   they load, which this process has long done. The child creates and publishes an announcement:
   a request that reads and writes PostgreSQL and queues a job through the school's outbox; the
   job runs in-process. Off (the production preload without OTEL_ENABLED): nothing from
   @opentelemetry loads and no trace context reaches logs or job data. On (an in-memory
   exporter): the request, its queries and the job are spans of one trace, and log lines carry
   its trace_id; with the production preload the spans reach a stand-in OTLP collector.
   Then the alert rules, their runbooks and the dashboard (AR-CQO-2) and the metrics added for
   them (AR-CQO-3). */

const ROOT = path.resolve(import.meta.dirname, "../..");

const runChild = (preload, extraEnv = {}) =>
  new Promise((resolve, reject) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "school-tracing-"));
    const out = path.join(dir, "result.json");
    const env = {
      ...process.env,
      LOG_LEVEL: "info",
      ACCESS_LOG: "stdout",
      TRACE_TEST_TOKEN: tokenFor(h.admin.id, "ADMIN"),
      TRACE_TEST_OUT: out,
      OTEL_ENABLED: "false"
    };
    delete env.REDIS_URL;
    delete env.OTEL_EXPORTER_OTLP_ENDPOINT;
    Object.assign(env, extraEnv);
    execFile(
      process.execPath,
      ["--import", preload, "test/helpers/tracing-child.js"],
      { cwd: ROOT, env, timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        let result;
        try {
          result = JSON.parse(readFileSync(out, "utf8"));
        } catch {
          /* reported below */
        }
        rmSync(dir, { recursive: true, force: true });
        if (error || !result) return reject(new Error(`tracing child failed: ${error?.message}\n${stdout}\n${stderr}`));
        const logs = stdout
          .split("\n")
          .filter(line => line.startsWith("{"))
          .map(line => {
            try {
              return JSON.parse(line);
            } catch {
              return null;
            }
          })
          .filter(Boolean);
        resolve({ result, logs });
      }
    );
  });

const outboxPayload = async announcementId =>
  (
    await h.pool.query("SELECT payload FROM job_outbox WHERE payload->>'announcementId' = $1", [announcementId])
  ).rows.map(row => row.payload);

describe("tracing (OpenTelemetry, AR-CQO-1)", () => {
  it("off: no SDK starts, nothing from @opentelemetry loads, logs and job data carry no trace", async () => {
    const { result, logs } = await runChild("./src/common/observability/tracing.register.js");
    assert.equal(result.draft.status, 201);
    assert.equal(result.publication.status, 200);
    assert.equal(result.tracingActive, false);
    assert.equal(result.otelGlobal, false, "no global tracer provider is registered");
    if (result.otelModules) assert.deepEqual(result.otelModules, [], "no @opentelemetry module is loaded");
    assert.equal(result.spans.length, 0);
    const requestLines = logs.filter(line => line.requestId === result.publication.requestId);
    assert.ok(requestLines.length > 0, "the access log has the request");
    assert.ok(
      logs.every(line => !("trace_id" in line)),
      "no log line has a trace_id"
    );
    const [payload] = await outboxPayload(result.draft.id);
    assert.ok(payload, "the job went through the outbox");
    assert.equal(payload._trace, undefined, "the job's data has no trace context");
  });

  it("on: the request, its database queries and the job it queued share one trace; logs carry its trace_id", async () => {
    const { result, logs } = await runChild("./test/helpers/tracing-preload.js");
    assert.equal(result.publication.status, 200);
    assert.equal(result.tracingActive, true);
    const { spans } = result;

    /* The request span: route template, request id and school, no personal data */
    const request = spans.find(
      span =>
        span.kind === 1 &&
        span.attributes["http.route"] === "/api/v1/communication/announcements/:announcementId/publication"
    );
    assert.ok(request, `a server span for the publication request (got ${spans.map(s => s.name).join(", ")})`);
    assert.equal(request.name, "POST /api/v1/communication/announcements/:announcementId/publication");
    assert.equal(request.service, "school-api");
    assert.equal(request.attributes["request.id"], result.publication.requestId);
    assert.equal(request.attributes["school.id"], h.tenant.id);
    assert.equal(request.attributes["user.role"], "ADMIN");
    for (const key of ["client.address", "network.peer.address", "user_agent.original"]) {
      assert.equal(request.attributes[key], undefined, `no ${key} on the request span`);
    }

    const inTrace = spans.filter(span => span.traceId === request.traceId);
    const byId = new Map(inTrace.map(span => [span.spanId, span]));
    const descendsFrom = (span, ancestor) => {
      for (let at = span; at; at = byId.get(at.parentSpanId)) if (at.parentSpanId === ancestor.spanId) return true;
      return false;
    };

    /* PostgreSQL queries made by the request, inside the school, without parameter values */
    const queries = inTrace.filter(
      span => span.attributes["db.system"] === "postgresql" || span.attributes["db.system.name"] === "postgresql"
    );
    assert.ok(
      queries.some(span => descendsFrom(span, request)),
      "the request's queries are its child spans"
    );
    assert.ok(
      queries.some(span => span.attributes["school.id"] === h.tenant.id),
      "query spans carry the school"
    );

    /* The job queued by the request (through the outbox) continues the same trace */
    const job = inTrace.find(span => span.name === "job communication.publishAnnouncement");
    assert.ok(job, "the job's span is in the request's trace");
    assert.equal(job.kind, 4, "a consumer span");
    assert.ok(descendsFrom(job, request), "the job descends from the request");
    assert.equal(job.attributes["job.name"], "communication.publishAnnouncement");
    assert.equal(job.attributes["school.id"], h.tenant.id);
    assert.ok(
      inTrace.some(span => span.parentSpanId === job.spanId || descendsFrom(span, job)),
      "the job's own queries are its child spans"
    );
    const [payload] = await outboxPayload(result.draft.id);
    assert.match(payload._trace.traceparent, new RegExp(`^00-${request.traceId}-[0-9a-f]{16}-0[01]$`));

    /* No URL with a query string, no statement with values */
    for (const span of spans) {
      for (const key of ["url.full", "http.url", "http.target", "url.path"]) {
        if (typeof span.attributes[key] === "string")
          assert.ok(!span.attributes[key].includes("?"), `${key} has no query`);
      }
      assert.equal(span.attributes["url.query"], undefined);
    }

    /* Log lines written during the request carry its trace id */
    const access = logs.find(line => line.log === "access" && line.requestId === result.publication.requestId);
    assert.ok(access, "the access-log line of the request");
    assert.equal(access.trace_id, request.traceId);
    assert.match(access.span_id, /^[0-9a-f]{16}$/);
    assert.equal(result.missing.status, 404);
    const missingSpan = spans.find(
      span => span.kind === 1 && span.attributes["request.id"] === result.missing.requestId
    );
    const warning = logs.find(line => line.level === "warn" && line.req?.id === result.missing.requestId);
    assert.ok(warning, "the application log's line for the 404");
    assert.equal(warning.trace_id, missingSpan.traceId);
  });

  it("on with the production preload: spans reach an OTLP/HTTP collector in batches", async () => {
    /* A stand-in collector: OTLP/HTTP JSON on POST /v1/traces */
    const received = [];
    const collector = http.createServer((req, res) => {
      let body = "";
      req.on("data", chunk => (body += chunk));
      req.on("end", () => {
        received.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      });
    });
    collector.listen(0, "127.0.0.1");
    await once(collector, "listening");
    try {
      const { result, logs } = await runChild("./src/common/observability/tracing.register.js", {
        OTEL_ENABLED: "true",
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collector.address().port}`,
        OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer collector-token"
      });
      assert.equal(result.tracingActive, true);
      assert.ok(logs.some(line => line.msg === "Tracing enabled (OpenTelemetry, OTLP/HTTP)" && line.collector));
      assert.ok(received.length > 0, "the collector received spans");
      assert.ok(received.every(request => request.path === "/v1/traces" && request.auth === "Bearer collector-token"));
      const spans = received.flatMap(({ body }) =>
        body.resourceSpans.flatMap(resource =>
          resource.scopeSpans.flatMap(scope =>
            scope.spans.map(span => ({
              name: span.name,
              service: resource.resource.attributes.find(a => a.key === "service.name")?.value.stringValue
            }))
          )
        )
      );
      assert.ok(
        spans.some(
          span =>
            span.name === "POST /api/v1/communication/announcements/:announcementId/publication" &&
            span.service === "school-api"
        )
      );
      assert.ok(spans.some(span => span.name === "job communication.publishAnnouncement"));
    } finally {
      collector.close();
    }
  });

  it("off in this process: a job's trace context from a traced process is stripped before its handler runs", async () => {
    const { TRACE_KEY, traceJob, tracingActive } = await import("../../src/common/observability/tracing.js");
    assert.equal(tracingActive(), false);
    const seen = await traceJob(
      "framework.test",
      {
        tenantId: "t",
        value: 1,
        [TRACE_KEY]: { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" }
      },
      { attempt: 1 },
      async data => data
    );
    assert.deepEqual(seen, { tenantId: "t", value: 1 });
  });

  it("production: OTEL_ENABLED without a collector endpoint, or a sampling share outside 0 to 1, is refused", async () => {
    const noEndpoint = await startProcess("src/server.js", productionEnv({ OTEL_ENABLED: "true" }));
    assert.notEqual(noEndpoint.code, 0);
    assert.match(noEndpoint.output, /OTEL_ENABLED=true requires OTEL_EXPORTER_OTLP_ENDPOINT/);
    const badRatio = await startProcess("src/server.js", productionEnv({ OTEL_TRACES_SAMPLER_ARG: "1.5" }));
    assert.notEqual(badRatio.code, 0);
    assert.match(badRatio.output, /OTEL_TRACES_SAMPLER_ARG must be a number from 0 to 1/);
  });
});

describe("alert rules and dashboard as code (AR-CQO-2)", () => {
  const read = file => readFileSync(path.join(ROOT, file), "utf8");
  const scrape = async () =>
    (await fetch(`${h.base}/metrics`, { headers: { authorization: "Bearer test-metrics-token" } })).text();
  /* Written by the backup job's textfile collector, not by the API */
  const external = new Set(["school_backup_last_success_timestamp_seconds"]);

  it("every rule has an expression, a severity, a summary and a runbook section in OPERATIONS.md", () => {
    const operations = read("docs/OPERATIONS.md");
    const blocks = read("ops/prometheus/alerts.yml")
      .split(/\n\s*- alert: /)
      .slice(1);
    assert.ok(blocks.length >= 30, `rules found: ${blocks.length}`);
    const names = new Set();
    for (const block of blocks) {
      const name = block.split("\n")[0].trim();
      assert.ok(!names.has(name), `${name} is defined once`);
      names.add(name);
      assert.match(block, /\n\s+expr: \S/, `${name} has an expression`);
      assert.match(block, /severity: (page|ticket) /, `${name} has a severity`);
      assert.match(block, /\n\s+summary: "/, `${name} has a summary`);
      assert.match(
        block,
        new RegExp(`runbook_url: "https://\\S+/docs/OPERATIONS\\.md#${name.toLowerCase()}"`),
        `${name} links its runbook`
      );
      assert.ok(operations.includes(`\n#### ${name}\n`), `OPERATIONS.md has a runbook for ${name}`);
    }
  });

  it("every school_* metric the dashboard uses exists, and school_ready says whether the API is ready", async () => {
    const dashboard = JSON.parse(read("ops/grafana/school-overview.json"));
    const used = new Set();
    for (const panel of dashboard.panels) {
      for (const target of panel.targets ?? []) {
        for (const match of target.expr.matchAll(/\b(school_[a-z0-9_]+)/g))
          used.add(match[1].replace(/_(bucket|sum|count)$/, ""));
      }
    }
    assert.ok(used.size > 20);
    const text = await scrape();
    const missing = [...used].filter(name => !external.has(name) && !text.includes(`# TYPE ${name} `));
    assert.deepEqual(missing, []);
    assert.match(text, /\nschool_ready 1\n/);
    assert.match(text, /school_messages_total\{channel="sms",outcome="failed"\} \d+/);
    assert.match(text, /school_pdf_renders_total\{outcome="completed"\} \d+/);
  });

  it("messages are counted by channel and outcome at the provider hand-over", async () => {
    const { measured } = await import("../../src/common/messaging/deliveryMetrics.js");
    const count = async (channel, outcome) =>
      Number(
        new RegExp(`school_messages_total\\{channel="${channel}",outcome="${outcome}"\\} (\\d+)`).exec(
          await scrape()
        )[1]
      );
    const before = { sent: await count("whatsapp", "sent"), rejected: await count("whatsapp", "rejected") };
    await measured("whatsapp", async () => ({ status: "QUEUED" }))({});
    await assert.rejects(
      measured("whatsapp", async () => {
        throw Object.assign(new Error("template not approved"), { permanent: true });
      })({})
    );
    assert.equal(await count("whatsapp", "sent"), before.sent + 1);
    assert.equal(await count("whatsapp", "rejected"), before.rejected + 1);
  });
});
