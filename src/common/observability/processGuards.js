import { isLostConnection } from "../database/connectionErrors.js";
import { logger } from "../logging/logger.js";
import { flushErrorReporting, reportError } from "./errorReporter.js";

/* An uncaught exception leaves the process in an unknown state, so it exits (the
   orchestrator restarts it). One kind is known to be safe: a database connection that the
   server or the network closed (a failover, an administrator ending a session, the
   idle-in-transaction limit) and that reached no listener. The pool discards that client,
   the request using it fails on its own, and exiting would interrupt every school. The
   pools attach a listener to every client (tenancy/context.js); this is the backstop. */
export const uncaughtExceptionHandler =
  (processName, { exit = code => process.exit(code) } = {}) =>
  async error => {
    if (isLostConnection(error)) {
      logger.error({ err: error, process: processName }, "Database connection lost; the process keeps running");
      reportError(error, { source: "process" });
      return;
    }
    logger.fatal({ err: error, process: processName }, "Uncaught exception; exiting");
    reportError(error, { source: "process" });
    await flushErrorReporting();
    exit(1);
  };

/* Last-resort handlers for the API and the worker: an unexpected error outside a request
   or job is logged with its stack and reported. A stray rejected promise is logged and the
   process keeps serving. */
export const installProcessGuards = processName => {
  process.on("unhandledRejection", reason => {
    logger.error({ err: reason, process: processName }, "Unhandled promise rejection");
    reportError(reason instanceof Error ? reason : new Error(String(reason)), { source: "process" });
  });
  process.on("uncaughtException", uncaughtExceptionHandler(processName));
};
