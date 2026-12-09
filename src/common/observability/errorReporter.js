import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";
import { withoutParams } from "../logging/redact.js";
import { tracingActive } from "./tracing.js";
import { counter } from "./metrics.js";

/* One place to report unexpected errors (HTTP 500s, jobs that failed for good).
   Always logged and counted. With SENTRY_DSN set and @sentry/node installed,
   also sent to Sentry. Never pass request bodies: they can hold personal data.
   @sentry/node is deliberately not a dependency (AUD-153): it is loaded only when
   SENTRY_DSN is set, and an image gets it with the build argument EXTRA_NPM_PACKAGES
   (Dockerfile, docs/OPERATIONS.md). It brings its own OpenTelemetry setup, which is skipped
   when this API's tracing is on (OTEL_ENABLED), so the two never compete. */

const unexpected = counter("unexpected_errors_total", "Unexpected errors", ["source"]);
/* Present from start-up, so the first error after a restart is an increase an alert can see */
for (const source of ["http", "job", "process"]) unexpected.inc({ source }, 0);
let sentry = null;

/* Database errors carry query parameters ("Failed query: … params: Asha,asha@x.in"),
   i.e. personal data: the query shape is kept, the values dropped (logging/redact.js) */
const scrub = event => {
  for (const exception of event.exception?.values ?? []) exception.value = withoutParams(exception.value);
  if (event.message) event.message = withoutParams(event.message);
  delete event.request?.data;
  return event;
};

export const initErrorReporting = async () => {
  if (!env.sentryDsn) return;
  try {
    const moduleName = "@sentry/node";
    sentry = await import(moduleName);
    sentry.init({
      dsn: env.sentryDsn,
      environment: env.nodeEnv,
      sendDefaultPii: false,
      beforeSend: scrub,
      ...(tracingActive() && { skipOpenTelemetrySetup: true })
    });
    logger.info("Error reporting to Sentry enabled");
  } catch {
    logger.warn(
      "SENTRY_DSN is set but @sentry/node is not installed (build the image with EXTRA_NPM_PACKAGES=@sentry/node); errors are only logged"
    );
  }
};

/* source: "http" | "job"; context: small, non-personal tags (requestId, tenantId, job) */
export const reportError = (error, { source = "http", ...context } = {}) => {
  unexpected.inc({ source });
  sentry?.withScope(scope => {
    scope.setTags({ source, ...context });
    sentry.captureException(error);
  });
};

export const flushErrorReporting = () => sentry?.flush(2000);
