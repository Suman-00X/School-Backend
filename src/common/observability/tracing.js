import { register } from "node:module";
import env from "../config/env.config.js";

/* OpenTelemetry tracing (AR-CQO-1). Off unless OTEL_ENABLED=true. Then the preload
   (tracing.register.js, `node --import`) starts it before the app's modules load, so incoming
   HTTP requests, Express routes, PostgreSQL, MongoDB and Redis calls become spans, exported
   over OTLP/HTTP to OTEL_EXPORTER_OTLP_ENDPOINT (the exporter reads it and _HEADERS itself).

   Off: nothing from @opentelemetry is loaded, no hook is registered and every helper below
   returns at once (the logger gets no mixin, jobs carry no trace context).

   On, what spans carry: service.name (school-api / school-worker), the route template,
   request.id, school.id (the tenant id) and, for jobs, job.name and job.attempt. Never
   personal data: query strings are dropped from URLs, signed-download tokens are cut from
   paths, request spans lose the caller's IP address and user agent, database statements have
   no parameter values (the instrumentations' defaults), and exception messages lose
   "params: …" like error reports do.

   A job queued while a span is active carries its trace context in data._trace (queue.js),
   so the job's span joins the request's trace, through the outbox and BullMQ alike. */

/* The packages whose instrumentation needs the ESM loader hook (import-in-the-middle) */
export const INSTRUMENTED_PACKAGES = ["express", "pg", "pg-pool", "mongodb", "ioredis", "http", "https"];
/* Probes and scrapes are not traced */
const UNTRACED_PATHS = new Set(["/health", "/ready", "/metrics"]);
/* Paths whose last segment is a credential (as in the access log) */
const SECRET_PATH = /(\/files\/signed\/)[^/?#]+/;
const URL_ATTRIBUTES = ["url.full", "http.url", "http.target", "url.path"];
/* Who called (IP address, browser): personal data, kept out of request spans (the access log
   has them, in India, with its own retention) */
const CALLER_ATTRIBUTES = [
  "client.address",
  "network.peer.address",
  "network.peer.port",
  "user_agent.original",
  "http.client_ip",
  "http.user_agent",
  "net.peer.ip",
  "net.peer.port"
];
const SERVER_SPAN = 1;
/* Job data key for the trace context */
export const TRACE_KEY = "_trace";

let api = null;
let provider = null;
let tracer = null;
/* () -> the current school's id, or null (set by bootstrap.js: tenancy is loaded after the preload) */
let currentSchool = () => null;
/* HTTP server span -> its Express request, for the attributes known only at the end */
const requests = new WeakMap();

export const tracingActive = () => api !== null;

const withoutParams = text => (typeof text === "string" ? text.replace(/params:[\s\S]*/i, "params: [removed]") : text);
const cleanUrl = value =>
  typeof value === "string" ? value.split(/[?#]/)[0].replace(SECRET_PATH, "$1[redacted]") : value;
const pathOf = url => (url ?? "").split("?")[0];

/* school.id on every span started inside a school; at the end of a request span, the values
   only known then; URLs without query strings or tokens on every span */
const contextProcessor = {
  onStart: span => {
    const school = currentSchool();
    if (school) span.setAttribute("school.id", school);
  },
  onEnding: span => {
    const req = requests.get(span);
    if (req) {
      requests.delete(span);
      if (req.routePattern) {
        span.setAttribute("http.route", req.routePattern);
        span.updateName(`${req.method} ${req.routePattern}`);
      }
      if (req.context?.tenantId) span.setAttribute("school.id", req.context.tenantId);
      if (req.context?.role) span.setAttribute("user.role", req.context.role);
    }
    const attributes = span.attributes ?? {};
    for (const key of URL_ATTRIBUTES) {
      if (typeof attributes[key] === "string") span.setAttribute(key, cleanUrl(attributes[key]));
    }
    if ("url.query" in attributes) delete attributes["url.query"];
    if (span.kind === SERVER_SPAN) for (const key of CALLER_ATTRIBUTES) delete attributes[key];
  },
  onEnd: () => {},
  forceFlush: async () => {},
  shutdown: async () => {}
};

const instrumentations = async () => {
  const [{ registerInstrumentations }, http, express, pg, mongodb, ioredis] = await Promise.all([
    import("@opentelemetry/instrumentation"),
    import("@opentelemetry/instrumentation-http"),
    import("@opentelemetry/instrumentation-express"),
    import("@opentelemetry/instrumentation-pg"),
    import("@opentelemetry/instrumentation-mongodb"),
    import("@opentelemetry/instrumentation-ioredis")
  ]);
  registerInstrumentations({
    instrumentations: [
      new http.HttpInstrumentation({
        ignoreIncomingRequestHook: req => UNTRACED_PATHS.has(pathOf(req.url)),
        /* Outgoing calls (SMS, S3, gateways) only inside a request or job */
        requireParentforOutgoingSpans: true
      }),
      /* Route handlers only; a span per middleware and router layer would be noise */
      new express.ExpressInstrumentation({ ignoreLayersType: ["middleware", "router"] }),
      /* Only inside a request or job: no spans for pool housekeeping and background polling */
      new pg.PgInstrumentation({ requireParentSpan: true }),
      new mongodb.MongoDBInstrumentation({ requireParentSpan: true }),
      new ioredis.IORedisInstrumentation({ requireParentSpan: true })
    ]
  });
};

/* Start tracing in this process. service: "school-api" | "school-worker".
   exporter (tests): a span exporter used synchronously instead of the OTLP one.
   hook: register the ESM loader hook (only effective before the app's modules load). */
export const startTracing = async ({ service, exporter, hook = true, sampleRatio = env.otel.sampleRatio } = {}) => {
  if (api) return true;
  if (hook) {
    register("@opentelemetry/instrumentation/hook.mjs", import.meta.url, {
      data: { include: INSTRUMENTED_PACKAGES }
    });
  }
  const [otel, core, sdk, hooks, resources] = await Promise.all([
    import("@opentelemetry/api"),
    import("@opentelemetry/core"),
    import("@opentelemetry/sdk-trace"),
    import("@opentelemetry/context-async-hooks"),
    import("@opentelemetry/resources")
  ]);
  const spanExporter = exporter ?? new (await import("@opentelemetry/exporter-trace-otlp-http")).OTLPTraceExporter();
  otel.context.setGlobalContextManager(new hooks.AsyncLocalStorageContextManager().enable());
  otel.propagation.setGlobalPropagator(new core.W3CTraceContextPropagator());
  provider = new sdk.TracerProvider({
    resource: resources.resourceFromAttributes({
      "service.name": env.otel.serviceName ?? service ?? "school-api",
      "service.namespace": "school",
      "service.version": env.appVersion,
      "deployment.environment.name": env.appEnv
    }),
    /* A caller's sampled traceparent is followed; new traces keep sampleRatio of them */
    sampler: new sdk.ParentBasedSampler({ root: new sdk.TraceIdRatioBasedSampler(sampleRatio) }),
    spanProcessors: [
      contextProcessor,
      exporter
        ? new sdk.SimpleSpanProcessor({ exporter: spanExporter })
        : new sdk.BatchSpanProcessor({ exporter: spanExporter, exportTimeoutMillis: 10_000 })
    ]
  });
  otel.trace.setGlobalTracerProvider(provider);
  await instrumentations();
  api = otel;
  tracer = otel.trace.getTracer("school-backend");
  return true;
};

/* Exporter and SDK problems go to the application log (warnings and errors only) */
export const logTracingDiagnostics = logger => {
  if (!api) return;
  const write =
    level =>
    (message, ...args) =>
      logger[level]({ otel: args.map(String).join(" ") }, message);
  api.diag.setLogger(
    { error: write("error"), warn: write("warn"), info: () => {}, debug: () => {}, verbose: () => {} },
    api.DiagLogLevel.WARN
  );
};

/* OTEL_ENABLED=true, but the process was started without the preload */
export const warnIfTracingMissing = logger => {
  if (env.otel.enabled && !api) {
    logger.warn(
      "OTEL_ENABLED=true but tracing did not start: run node --import ./src/common/observability/tracing.register.js (npm start, npm run worker and the images do)"
    );
  }
};

/* Export the spans still buffered (tests; stopTracing does it at shutdown) */
export const flushTracing = async () => {
  await provider?.forceFlush();
};

/* Shutdown: export the spans still buffered, waiting at most 3 s for an unreachable collector */
export const stopTracing = async () => {
  if (!provider) return;
  await Promise.race([provider.shutdown().catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000).unref())]);
};

/* bootstrap.js: fn() -> the current school's id (spans started inside a school carry it) */
export const traceSchoolsWith = fn => {
  currentSchool = fn;
};

/* pino mixin: the active span's ids on every log line written inside it */
export const traceFields = () => {
  const span = api?.trace.getActiveSpan();
  if (!span) return {};
  const { traceId, spanId, traceFlags } = span.spanContext();
  return { trace_id: traceId, span_id: spanId, trace_flags: `0${traceFlags.toString(16)}` };
};

/* Express middleware (mounted only when tracing is on): the request span gets the request id
   now, and the route template, school and role when it ends */
export const traceRequest = (req, res, next) => {
  const span = api?.trace.getActiveSpan();
  if (span?.isRecording()) {
    span.setAttribute("request.id", req.id);
    requests.set(span, req);
  }
  next();
};

/* The active trace context to carry into a queued job, or undefined (off, or no trace) */
export const traceCarrier = () => {
  if (!api) return undefined;
  const carrier = {};
  api.propagation.inject(api.context.active(), carrier);
  return carrier.traceparent ? carrier : undefined;
};

/* Run a job attempt in a span that continues the trace the job was queued in.
   fn(data) gets the job's data without the trace context. */
export const traceJob = (name, data, { attempt } = {}, fn) => {
  const carrier = data && typeof data === "object" ? data[TRACE_KEY] : undefined;
  let jobData = data;
  if (carrier !== undefined) {
    const { [TRACE_KEY]: _carrier, ...rest } = data;
    jobData = rest;
  }
  if (!api) return fn(jobData);
  const parent = carrier ? api.propagation.extract(api.ROOT_CONTEXT, carrier) : api.ROOT_CONTEXT;
  const attributes = {
    "job.name": name,
    ...(attempt && { "job.attempt": attempt }),
    ...(jobData?.tenantId && { "school.id": jobData.tenantId })
  };
  return tracer.startActiveSpan(`job ${name}`, { kind: api.SpanKind.CONSUMER, attributes }, parent, async span => {
    try {
      return await fn(jobData);
    } catch (error) {
      span.recordException({
        name: error?.name ?? "Error",
        message: withoutParams(String(error?.message ?? error)),
        stack: withoutParams(error?.stack)
      });
      span.setStatus({ code: api.SpanStatusCode.ERROR, message: withoutParams(String(error?.message ?? error)) });
      throw error;
    } finally {
      span.end();
    }
  });
};
