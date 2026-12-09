import fs from "node:fs";
import net from "node:net";
import path from "node:path";

/* Hermetic test process (AUD-092). Imported FIRST by test/e2e.test.js, before anything loads
   src/common/config/env.config.js:

   - dotenv reads an empty file (DOTENV_PATH=/dev/null): the developer's .env, with its cloud
     databases, log level, Redis or error-tracker settings, never reaches a test
   - every setting the app reads (every key in .env.example and every key the config readers
     name) is removed from the inherited shell environment; the harness then sets exactly the
     ones the tests need (test/helpers/harness.js). Kept: the PDF browser path (a local
     binary) and the TEST_* / SUITES switches of the test runner itself
   - outgoing TCP connections may only go to this machine (loopback or a unix socket): a
     test can never reach a cloud database or a real provider, whatever the environment says.
     The suites' stand-ins (fake SMS/e-mail/S3/gateway servers, Redis, the in-memory
     databases) all listen on 127.0.0.1.

   TEST_LOG_LEVEL=debug shows the API's logs (default silent). */

const ROOT = path.resolve(import.meta.dirname, "../..");

/* Local binaries, not connections */
const KEEP = new Set(["PDF_BROWSER_PATH", "PDF_BROWSER_NO_SANDBOX", "PG_BIN", "MONGO_TOOLS_BIN"]);

const appSettings = () => {
  const keys = new Set();
  const example = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");
  for (const [, key] of example.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)) keys.add(key);
  const configDir = path.join(ROOT, "src/common/config");
  for (const file of fs.readdirSync(configDir).filter(name => name.endsWith(".js"))) {
    const source = fs.readFileSync(path.join(configDir, file), "utf8");
    for (const [, key] of source.matchAll(/\(\s*"([A-Z][A-Z0-9_]{2,})"/g)) keys.add(key);
    for (const [, key] of source.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) keys.add(key);
  }
  /* Read outside the config module, or by libraries the app uses */
  for (const key of [
    "REDIS_URL",
    "SENTRY_DSN",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_PROFILE",
    "AWS_REGION",
    "AWS_ENDPOINT_URL"
  ])
    keys.add(key);
  return keys;
};

export const clearedSettings = [];
for (const key of appSettings()) {
  if (KEEP.has(key) || !(key in process.env)) continue;
  delete process.env[key];
  clearedSettings.push(key);
}
for (const key of Object.keys(process.env)) {
  if (KEEP.has(key)) continue;
  if (/^(OTEL|DOTENV|SENTRY|TENANT|PG|MONGO(?!MS)|S3|SMTP|SMS|WHATSAPP|MSG91|RAZORPAY)_/.test(key)) {
    delete process.env[key];
    clearedSettings.push(key);
  }
}

Object.assign(process.env, {
  DOTENV_PATH: "/dev/null",
  DOTENV_CONFIG_PATH: "/dev/null",
  NODE_ENV: "test",
  APP_ENV: "test",
  LOG_LEVEL: process.env.TEST_LOG_LEVEL || "silent"
});

/* ---------- loopback-only network ---------- */

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|::1|::ffff:127(?:\.\d{1,3}){3}|0\.0\.0\.0|::)$/i;
export const isLocalHost = host => !host || LOOPBACK.test(String(host).replace(/^\[|\]$/g, ""));

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  /* net.connect() hands its normalised arguments over as one array */
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = first && typeof first === "object" ? first : { port: first, host: args[1] };
  if (!options.path && !isLocalHost(options.host)) {
    const error = Object.assign(
      new Error(
        `Test network guard: connection to ${options.host}:${options.port} refused (tests only reach 127.0.0.1)`
      ),
      { code: "ECONNREFUSED" }
    );
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return connect.apply(this, args);
};

/* Every database/cache URL the process ends up with must point at this machine. The harness
   calls this after it has set its own; a remote host stops the run before any connection. */
export const assertLocalConnections = (env = process.env) => {
  const remote = [];
  for (const [key, value] of Object.entries(env)) {
    if (!value || !/(_URL|_URI|_TEMPLATE)$/.test(key) || !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) continue;
    if (/^(APP_URL|WEB_APP_URL)$/.test(key)) continue;
    const hosts = value.replace(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?/i, "").split(/[/?#]/)[0];
    for (const host of hosts.split(",")) {
      const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
      if (!isLocalHost(name)) remote.push(`${key} (${name})`);
    }
  }
  if (remote.length) throw new Error(`Tests only use local databases and services; remote: ${remote.join(", ")}`);
};
