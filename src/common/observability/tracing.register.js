/* Tracing preload: the API and the worker start with

     node --import ./src/common/observability/tracing.register.js src/server.js   (or src/worker.js)

   (npm start, npm run worker and the images do). With OTEL_ENABLED=true it starts tracing
   before the app's modules load, which is what lets the instrumentations hook express, pg,
   mongodb and ioredis. Otherwise it does nothing: nothing from @opentelemetry is loaded. */
import env from "../config/env.config.js";
import { logTracingDiagnostics, startTracing } from "./tracing.js";

if (env.otel.enabled) {
  const service = /worker\.js$/.test(process.argv[1] ?? "") ? "school-worker" : "school-api";
  await startTracing({ service });
  const { logger } = await import("../logging/logger.js");
  logTracingDiagnostics(logger);
  /* The collector's host only: a URL can carry credentials */
  let collector = null;
  try {
    collector = new URL(env.otel.endpoint).host;
  } catch {
    /* unset: the exporter's default, localhost:4318 */
  }
  logger.info(
    { service: env.otel.serviceName ?? service, collector, sampleRatio: env.otel.sampleRatio },
    "Tracing enabled (OpenTelemetry, OTLP/HTTP)"
  );
}
