import app from "./app.js";
import env, { assertReadyToServe, productionExceptions } from "./common/config/env.config.js";
import { logger } from "./common/logging/logger.js";
import { startInfrastructure, stopInfrastructure } from "./bootstrap.js";
import { installProcessGuards } from "./common/observability/processGuards.js";
import { warnIfTracingMissing } from "./common/observability/tracing.js";
import { applyServerTimeouts } from "./common/http/serverTimeouts.js";
import { gracefulShutdown } from "./common/http/lifecycle.js";

installProcessGuards("api");
warnIfTracingMissing(logger);

try {
  assertReadyToServe("API");
  for (const exception of productionExceptions()) {
    logger.warn({ setting: exception }, `${exception}=true: a production safeguard is turned off (docs/OPERATIONS.md)`);
  }
  await startInfrastructure();
  /* Behind a load balancer every client would share the balancer's IP, and the
     per-IP sign-in limits would throttle the whole school */
  if (env.isProduction && !env.trustProxyHops) {
    logger.warn(
      "TRUST_PROXY_HOPS is 0: set it to the number of proxies in front of the API, or per-IP limits see one IP"
    );
  }

  const server = app.listen(env.port);
  const timeouts = applyServerTimeouts(server);
  server.once("listening", () => {
    logger.info(
      { port: env.port, logLevel: env.logLevel, jobs: env.redisUrl ? "redis" : "in-process", timeouts },
      "API listening"
    );
  });

  /* Drain, then stop (common/http/lifecycle.js, AUD-073) */
  const shutdown = gracefulShutdown({
    server,
    stop: stopInfrastructure,
    timeoutMs: env.shutdown.timeoutMs,
    readinessDelayMs: env.shutdown.readinessDelayMs
  });
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} catch (error) {
  logger.fatal({ err: error }, "Startup failed");
  process.exit(1);
}
