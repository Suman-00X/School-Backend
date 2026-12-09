import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";

/* Start-up tests: run src/server.js or src/worker.js as a separate process */
const ROOT = path.resolve(import.meta.dirname, "../..");

/* A production environment every start-up check accepts; tests take one setting away */
export const productionEnv = (overrides = {}) => {
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    PORT: "1",
    DATABASE_URL: "postgres://x@127.0.0.1:1/x",
    MONGO_URI: "mongodb://127.0.0.1:1/x",
    REDIS_URL: "redis://127.0.0.1:1",
    JWT_SECRET: "a".repeat(64),
    PLATFORM_JWT_SECRET: "p".repeat(64),
    DATA_ENCRYPTION_KEY: "b".repeat(64),
    APP_URL: "https://api.school.example",
    WEB_APP_URL: "https://app.school.example",
    ALLOWED_ORIGINS: "https://app.school.example",
    TRUST_PROXY_HOPS: "1",
    STORAGE_DRIVER: "s3",
    S3_BUCKET: "school-files",
    EMAIL_DRIVER: "smtp",
    SMTP_URL: "smtp://mail.example:587",
    SMS_DRIVER: "http",
    SMS_HTTP_URL: "https://sms.example/send",
    PG_CONNECTION_TIMEOUT_MS: "500",
    ...overrides
  };
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete env[key];
  return env;
};

/* Run a process entry point (src/server.js, src/worker.js) and collect its exit and output */
export const startProcess = (entry, env, { timeoutMs = 20_000 } = {}) =>
  new Promise(resolve => {
    execFile(
      process.execPath,
      [path.join(ROOT, entry)],
      { cwd: os.tmpdir(), env, timeout: timeoutMs },
      (error, stdout, stderr) => resolve({ code: error ? (error.code ?? error.signal) : 0, output: stdout + stderr })
    );
  });
