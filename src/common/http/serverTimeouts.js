import env from "../config/env.config.js";

/* Timeouts of the API's HTTP server (see env.http). headersTimeout must exceed the
   keep-alive timeout (Node's rule for reused connections) and stay within requestTimeout. */
export const applyServerTimeouts = (server, settings = env.http) => {
  const keepAlive = settings.keepAliveTimeoutMs;
  const request = settings.requestTimeoutMs;
  const headers = Math.min(Math.max(settings.headersTimeoutMs, keepAlive + 1_000), request || Infinity);
  server.keepAliveTimeout = keepAlive;
  server.headersTimeout = headers;
  server.requestTimeout = request;
  return { keepAliveTimeoutMs: keepAlive, headersTimeoutMs: headers, requestTimeoutMs: request };
};
