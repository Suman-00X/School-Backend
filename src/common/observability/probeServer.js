import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";
import { renderMetrics } from "./metrics.js";
import { recordReadiness } from "./readiness.js";

/* A small HTTP listener for a process without an API (the worker, AUD-074):
   GET /metrics (Prometheus; Authorization: Bearer METRICS_TOKEN, off without the token),
   GET /health (the process is up), GET /ready (ready() -> { ready, ...details }).
   Not for the public internet: expose it on the internal network only. */

const sameSecret = (given, expected) =>
  timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(expected).digest());

const send = (res, status, body, type = "application/json") => {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
};

/* -> Promise<http.Server> listening on port (0: any free port) */
export const startProbeServer = ({ port, host = "0.0.0.0", ready }) => {
  const server = http.createServer(async (req, res) => {
    try {
      const path = (req.url ?? "").split("?")[0];
      if (req.method !== "GET") return send(res, 405, { success: false, message: "Method not allowed" });
      if (path === "/health") return send(res, 200, { success: true, message: "Worker is alive" });
      if (path === "/ready") {
        const state = await ready();
        return send(res, state.ready ? 200 : 503, { success: state.ready, data: state });
      }
      if (path === "/metrics") {
        const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
        if (env.metricsToken && sameSecret(token, env.metricsToken)) {
          recordReadiness((await ready()).ready);
          return send(res, 200, renderMetrics(), "text/plain; version=0.0.4");
        }
      }
      return send(res, 404, { success: false, message: "Not found" });
    } catch (error) {
      logger.error({ err: error }, "Probe request failed");
      return send(res, 500, { success: false, message: "Probe failed" });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
};
