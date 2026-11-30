import { writeFile } from "node:fs";
import { assertReadyToServe, productionExceptions } from "./common/config/env.config.js";
import { logger } from "./common/logging/logger.js";
import { startInfrastructure, stopInfrastructure } from "./bootstrap.js";
import { installProcessGuards } from "./common/observability/processGuards.js";

installProcessGuards("worker");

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

/* Liveness for container health checks (the worker has no HTTP listener): the file is
   rewritten every 15 s while the process and its event loop are alive */
if (process.env.WORKER_HEARTBEAT_FILE) {
  const beat = () => writeFile(process.env.WORKER_HEARTBEAT_FILE, new Date().toISOString(), () => {});
  beat();
  setInterval(beat, 15_000).unref();
}

const shutdown = async signal => {
  logger.info({ signal }, "Worker shutting down");
  await stopInfrastructure();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
