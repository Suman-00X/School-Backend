import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

/* Suite 70's API process. Started with a preload: test/helpers/tracing-preload.js (tracing on,
   in-memory exporter) or src/common/observability/tracing.register.js (OTEL_ENABLED unset:
   tracing off). On the test databases (env from the harness), it creates an announcement and
   publishes it (a request that queues a job through the school's outbox), runs the job, then
   writes the finished spans and what was loaded to TRACE_TEST_OUT (JSON). Its log lines (pino,
   JSON) are on stdout. */

/* Which @opentelemetry modules load from here on (synchronous hooks, Node 22.15+/23.5+) */
const otelModules = new Set();
const watching = typeof registerHooks === "function";
if (watching) {
  registerHooks({
    resolve: (specifier, context, nextResolve) => {
      if (specifier.startsWith("@opentelemetry/")) otelModules.add(specifier);
      return nextResolve(specifier, context);
    }
  });
}

const { startInfrastructure, stopInfrastructure } = await import("../../src/bootstrap.js");
const { drainJobs } = await import("../../src/common/jobs/queue.js");
const { flushTracing, tracingActive } = await import("../../src/common/observability/tracing.js");
const app = (await import("../../src/app.js")).default;

await startInfrastructure();
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}`;

const call = async (method, path, body) => {
  const response = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${process.env.TRACE_TEST_TOKEN}`, "content-type": "application/json" },
    body: body && JSON.stringify(body)
  });
  return { status: response.status, body: await response.json(), requestId: response.headers.get("x-request-id") };
};

const draft = await call("POST", "/api/v1/communication/announcements", {
  title: "Tracing check",
  body: "A request, its queries and the job it queues",
  audience: { roles: ["TEACHER"] },
  channels: ["IN_APP"]
});
const publication = await call("POST", `/api/v1/communication/announcements/${draft.body.data?.id}/publication`, {});
/* A 404: the application log's warning line for it (pino, not the access log) */
const missing = await call("GET", "/api/v1/communication/announcements/000000000000000000000000");
await drainJobs();
await flushTracing();

const spans = (globalThis.testSpanExporter?.getFinishedSpans() ?? []).map(span => ({
  name: span.name,
  kind: span.kind,
  traceId: span.spanContext().traceId,
  spanId: span.spanContext().spanId,
  parentSpanId: span.parentSpanContext?.spanId ?? null,
  scope: span.instrumentationScope?.name ?? null,
  service: span.resource?.attributes?.["service.name"] ?? null,
  attributes: span.attributes,
  status: span.status?.code ?? 0
}));
const result = {
  draft: {
    status: draft.status,
    id: draft.body.data?.id ?? null,
    requestId: draft.requestId,
    message: draft.body.message
  },
  publication: { status: publication.status, requestId: publication.requestId },
  missing: { status: missing.status, requestId: missing.requestId },
  tracingActive: tracingActive(),
  otelGlobal: Boolean(globalThis[Symbol.for("opentelemetry.js.api.1")]),
  otelModules: watching ? [...otelModules] : null,
  spans
};
/* A file, not stdout: pino writes to the same descriptor and would interleave */
writeFileSync(process.env.TRACE_TEST_OUT, JSON.stringify(result));

server.close();
await stopInfrastructure();
process.exit(0);
