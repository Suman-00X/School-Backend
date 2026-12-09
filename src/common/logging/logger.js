import pino from "pino";
import env from "../config/env.config.js";
import { traceFields, tracingActive } from "../observability/tracing.js";
import { errSerializer } from "./redact.js";

/* Structured JSON logs (pretty in development). Never log secrets:
   authorization headers and passwords are redacted, and errors lose the values of a failed
   query (redact.js, AUD-040). Writes to stdout are asynchronous (pino's default destination),
   flushed when the process exits. */
export const logger = pino({
  level: env.logLevel,
  /* On every line: which service, environment and release wrote it */
  base: { service: "school-backend", env: env.nodeEnv, version: env.appVersion, pid: process.pid },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: label => ({ level: label }) },
  serializers: { err: errSerializer },
  /* With tracing on (started by the preload, before this module loads): trace_id and span_id
     of the active span on every line, to jump from a log line to its trace */
  ...(tracingActive() && { mixin: traceFields }),
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      'req.headers["x-helpdesk-follow-up"]',
      "*.password",
      "*.currentPassword",
      "*.newPassword",
      "*.passwordHash",
      "*.token",
      "*.refreshToken",
      "*.accessToken"
    ],
    censor: "[redacted]"
  },
  ...(env.nodeEnv === "development" && {
    transport: { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss", ignore: "pid,hostname" } }
  })
});
