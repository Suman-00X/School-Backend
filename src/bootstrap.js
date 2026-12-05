import { closeMongo, connectMongo } from "./common/database/mongo.js";
import { closePostgres, connectPostgres, initPostgres } from "./common/database/postgres.js";
import { closeCache, initCache } from "./common/cache/cache.js";
import { closeHtmlPdf, drainHtmlPdf } from "./common/export/htmlPdf.js";
import { logger } from "./common/logging/logger.js";
import { startJobs, stopJobs } from "./common/jobs/queue.js";
import { flushErrorReporting, initErrorReporting } from "./common/observability/errorReporter.js";
import { stopWorkerPools } from "./common/workers/workerPool.js";
import * as schema from "./database.schema.js";
import "./jobs.js";

/* Start infrastructure for the API or the worker.
   runJobs: process background jobs in this process. With Redis, only the
   worker does; without Redis the API runs them in-process. */
export const startInfrastructure = async ({ runJobs = !process.env.REDIS_URL } = {}) => {
  await initErrorReporting();
  initPostgres(schema);
  await connectPostgres();
  await connectMongo();
  await initCache();
  await startJobs({ worker: runJobs });
};

/* deadline (ms since epoch): running jobs and PDF renders may finish until then (shutdown) */
export const stopInfrastructure = async ({ deadline = Date.now() } = {}) => {
  await stopJobs({ deadline });
  if (!(await drainHtmlPdf(deadline))) logger.warn("PDF renders still running at the shutdown deadline");
  /* Timetable solves still running are stopped (their requests answer 503) */
  await stopWorkerPools();
  await Promise.allSettled([closePostgres(), closeMongo(), closeCache(), closeHtmlPdf(), flushErrorReporting()]);
};

/* Backwards-compatible names used by scripts */
export const startDatabases = startInfrastructure;
export const stopDatabases = stopInfrastructure;
