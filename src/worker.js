import { writeFile } from "node:fs";
import env, { assertReadyToServe, productionExceptions } from "./common/config/env.config.js";
import { logger } from "./common/logging/logger.js";
import { startInfrastructure, stopInfrastructure } from "./bootstrap.js";
import { installProcessGuards } from "./common/observability/processGuards.js";
import { warnIfTracingMissing } from "./common/observability/tracing.js";
import { startProbeServer } from "./common/observability/probeServer.js";
import { jobsQueueUp } from "./common/jobs/queue.js";

installProcessGuards("worker");
warnIfTracingMissing(logger);

/* Background worker: processes queued jobs and schedules (requires REDIS_URL).
   Run one or more next to the API: `npm run worker`. */
if (!process.env.REDIS_URL) {
  logger.error("The worker needs REDIS_URL. Without Redis, the API process runs jobs itself.");
  process.exit(1);
}
try {
  assertReadyToServe("worker");
} catch (error) {
  logger.fatal({ err: error }, "Startup failed");
  process.exit(1);
}

for (const exception of productionExceptions()) {
  logger.warn({ setting: exception }, `${exception}=true: a production safeguard is turned off (docs/OPERATIONS.md)`);
}
await startInfrastructure({ runJobs: true });
logger.info("Worker started");

/* Metrics and probes (AUD-074): the worker runs the jobs, so their counters are here */
let stopping = false;
if (env.workerMetricsPort) {
  await startProbeServer({
    port: env.workerMetricsPort,
    ready: async () => {
      const redis = await jobsQueueUp();
      return { ready: redis && !stopping, redis, draining: stopping };
    }
  });
  logger.info({ port: env.workerMetricsPort }, "Worker probes listening (/metrics, /health, /ready)");
}

/* Liveness for container health checks (the worker has no HTTP listener): the file is
   rewritten every 15 s while the process and its event loop are alive */
if (process.env.WORKER_HEARTBEAT_FILE) {
  const beat = () => writeFile(process.env.WORKER_HEARTBEAT_FILE, new Date().toISOString(), () => {});
  beat();
  setInterval(beat, 15_000).unref();
}

/* Running jobs may finish until SHUTDOWN_TIMEOUT_MS; nothing new starts (AUD-073) */
const shutdown = async signal => {
  if (stopping) return;
  stopping = true;
  const deadline = Date.now() + env.shutdown.timeoutMs;
  logger.info({ signal, timeoutMs: env.shutdown.timeoutMs }, "Worker shutting down: running jobs may finish");
  const forced = setTimeout(() => {
    logger.error("Worker shutdown timed out; exiting");
    process.exit(1);
  }, env.shutdown.timeoutMs + 2_000);
  forced.unref();
  try {
    await stopInfrastructure({ deadline });
    logger.info("Worker stopped");
    process.exit(0);
  } catch (error) {
    logger.error({ err: error }, "Worker shutdown failed");
    process.exit(1);
  }
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
