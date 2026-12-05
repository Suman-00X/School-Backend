import express from "express";
import { sql } from "drizzle-orm";
import mongoose from "mongoose";
import { createHash, timingSafeEqual } from "node:crypto";
import env from "./common/config/env.config.js";
import { platformDb, poolStats, saturatedSchools } from "./common/tenancy/context.js";
import { cacheHealth } from "./common/cache/cache.js";
import { jobsDriverName } from "./common/jobs/queue.js";
import { outboxBacklog } from "./common/jobs/outbox.js";
import { httpMetrics } from "./common/observability/httpMetrics.middleware.js";
import { renderMetrics } from "./common/observability/metrics.js";
import { recordReadiness } from "./common/observability/readiness.js";
import { traceRequest, tracingActive } from "./common/observability/tracing.js";
import { requestLogger, requestStart } from "./common/logging/requestLogger.middleware.js";
import { accessLog } from "./common/logging/accessLog.middleware.js";
import { isDraining, requestsInFlight, trackRequests } from "./common/http/lifecycle.js";
import { anonymousRateLimit, securityHeaders } from "./common/http/security.js";
import { errorHandler, notFoundHandler } from "./common/http/errorHandler.middleware.js";
import { buildOpenApi, docsPage, DOCS_CSP } from "./common/openapi/openapi.js";
import downloadRoutes from "./common/storage/download.routes.js";
import v1 from "./routes.js";

const app = express();

app.disable("x-powered-by");

/* Last line of defence: secret columns never leave the API, even if a query
   (e.g. a relation `with: { user: true }`) selects them by mistake */
const SECRET_FIELDS = new Set(["passwordHash", "refreshHash", "previousRefreshHash", "tokenHash"]);
app.set("json replacer", (key, value) => (SECRET_FIELDS.has(key) ? undefined : value));
app.set("trust proxy", env.trustProxyHops);

app.use(requestStart);
app.use(trackRequests);
/* Access log (API monitoring) first, so its timing covers everything after it */
app.use(accessLog);
app.use(requestLogger);
app.use(httpMetrics);
/* Tracing on: request id, route template and school on the request's span */
if (tracingActive()) app.use(traceRequest);

/* Prometheus scrape endpoint: before rate limiting, off unless METRICS_TOKEN is set */
/* Compare digests: equal length always, so any input (including non-ASCII) is safe */
const sameSecret = (given, expected) =>
  timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(expected).digest());
app.get("/metrics", async (req, res, next) => {
  req.routePattern = "/metrics";
  const token = req.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!env.metricsToken || !sameSecret(token, env.metricsToken)) return next();
  /* school_ready: what GET /ready would answer now (alert SchoolApiNotReady) */
  recordReadiness((await readiness()).ready);
  res.type("text/plain; version=0.0.4").send(renderMetrics());
});

app.use(securityHeaders());

/* Liveness: the process is up */
app.get("/health", (req, res) => {
  req.routePattern = "/health";
  res.json({ success: true, message: "Service is healthy", data: { timestamp: new Date().toISOString() } });
});

/* The checks behind GET /ready (and school_ready at each scrape) */
const readiness = async () => {
  const checks = { postgres: false, mongo: mongoose.connection.readyState === 1 };
  const [, redis] = await Promise.all([
    platformDb()
      .execute(sql`select 1`)
      .then(() => {
        checks.postgres = true;
      })
      .catch(() => {
        /* reported as postgres: false */
      }),
    cacheHealth()
  ]);
  return { ready: checks.postgres && checks.mongo && !isDraining(), checks, redis };
};

/* Readiness: the platform database and the MongoDB server answer (for load balancers / Kubernetes).
   `schools` reports schools whose requests are waiting for a database connection (saturated
   pools). They do not make the instance unready: the same school is stalled on every
   instance, and taking instances out of the balancer would stop the other schools too.
   `redis` (when configured) and `jobs.outbox` (rows the queue has not taken, as of this
   process's last sweep) are reported the same way: Redis is shared by every instance, and
   while it is down requests still work (jobs wait in the outbox, the cache degrades). */
app.get("/ready", async (req, res) => {
  req.routePattern = "/ready";
  /* Shutting down: take this instance out of the balancer while requests finish (AUD-073) */
  if (isDraining()) {
    return res.status(503).json({
      success: false,
      message: "Service is shutting down",
      data: { draining: true, requestsInFlight: requestsInFlight() }
    });
  }
  const { ready, checks, redis } = await readiness();
  res.status(ready ? 200 : 503).json({
    success: ready,
    message: ready ? "Service is ready" : "Service is not ready",
    data: {
      ...checks,
      ...(redis.configured && { redis: redis.up }),
      schools: { open: poolStats().schools, saturated: saturatedSchools() },
      jobs: { driver: jobsDriverName() ?? null, outbox: outboxBacklog() }
    }
  });
});

/* Everything below is rate-limited; the probes and /metrics above are not (AUD-008) */
app.use(anonymousRateLimit());

/* Raw bodies are kept for routes that verify signatures (payment webhooks) */
app.use(
  express.json({
    limit: "1mb",
    verify: (req, res, buffer) => {
      req.rawBody = buffer;
    }
  })
);

/* The admin console is a page of the web app: a browser that opens it on the API's host is
   sent there (the page asks the system admin to sign in when there is no session cookie) */
app.get("/adminConsole", (req, res) => res.redirect(302, `${env.webAppUrl.replace(/\/$/, "")}/adminConsole`));

/* API documentation, generated from the route table */
let openApiDocument = null;
app.get("/api/v1/openapi.json", (req, res) => {
  openApiDocument ??= buildOpenApi(v1, {
    basePath: "/api/v1",
    title: "School Management API",
    version: "1.0.0",
    description: "Multi-tenant school management platform. See docs/API.md for conventions.",
    publicPaths: ["/api/v1/public"]
  });
  res.json(openApiDocument);
});
app.get("/api/docs", (req, res) => {
  res.setHeader("Content-Security-Policy", DOCS_CSP);
  res.type("html").send(docsPage("/api/v1/openapi.json"));
});

/* Short-lived signed downloads for local file storage */
app.use("/files", downloadRoutes);

app.use("/api/v1", v1);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
