import { logger } from "../logging/logger.js";

/* Graceful shutdown (AUD-073).

   On SIGTERM the API stops being "ready" first (GET /ready answers 503, so the load balancer
   stops sending new requests), waits SHUTDOWN_READINESS_DELAY_MS for it to notice, stops
   accepting connections, lets the requests in flight finish, then stops background work
   (in-process jobs and PDF renders finish, nothing new starts) and closes the pools. Whatever
   is still running after SHUTDOWN_TIMEOUT_MS is logged and the process exits with 1.
   The container's stop grace period must be longer than SHUTDOWN_TIMEOUT_MS. */

let draining = false;
let inFlight = 0;
/* Responses not finished yet, and the server once it is closing */
const open = new Set();
let closing = null;

export const isDraining = () => draining;
export const requestsInFlight = () => inFlight;

/* Counts requests in flight; while draining, asks clients to close their connection. A
   request that began before draining is answered with Connection: close too (if its headers
   are not sent yet), and once the server is closing its connection is closed as soon as it
   is idle: a load balancer's keep-alive connection would otherwise hold close() open until
   HTTP_KEEP_ALIVE_TIMEOUT_MS (65 s), past SHUTDOWN_TIMEOUT_MS (AR-W3T-2). */
export const trackRequests = (req, res, next) => {
  inFlight += 1;
  open.add(res);
  let counted = true;
  const done = () => {
    if (!counted) return;
    counted = false;
    inFlight -= 1;
    open.delete(res);
    if (closing) setImmediate(() => closing?.closeIdleConnections?.());
  };
  res.once("finish", done);
  res.once("close", done);
  if (draining) res.setHeader("Connection", "close");
  next();
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/* -> shutdown(signal). stop({ deadline }): background work and pools, given the time left. */
export const gracefulShutdown = ({
  server,
  stop,
  timeoutMs,
  readinessDelayMs,
  log = logger,
  exit = code => process.exit(code)
}) => {
  let started = false;
  return async signal => {
    if (started) return;
    started = true;
    draining = true;
    for (const res of open) if (!res.headersSent) res.setHeader("Connection", "close");
    const deadline = Date.now() + timeoutMs;
    log.info({ signal, requestsInFlight: inFlight, timeoutMs }, "Draining: readiness now answers 503");
    const forced = setTimeout(() => {
      log.error(
        { requestsInFlight: inFlight, connections: server.connectionsCount ?? undefined },
        "Shutdown timed out with work in flight; exiting"
      );
      exit(1);
    }, timeoutMs);
    forced.unref?.();
    try {
      /* Let the balancer see the 503 before connections are refused */
      await sleep(Math.min(readinessDelayMs, timeoutMs));
      await new Promise(resolve => {
        closing = server;
        server.close(() => resolve());
        /* Idle keep-alive connections would otherwise hold close() open */
        server.closeIdleConnections?.();
      });
      log.info("No requests in flight; stopping background work");
      await stop({ deadline });
      clearTimeout(forced);
      log.info("Shutdown complete");
      exit(0);
    } catch (error) {
      clearTimeout(forced);
      log.error({ err: error }, "Shutdown failed");
      exit(1);
    }
  };
};

/* Tests */
export const resetLifecycleForTests = () => {
  draining = false;
  closing = null;
};
