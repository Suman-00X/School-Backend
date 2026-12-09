import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { productionEnv, startProcess } from "../helpers/processes.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const REFUSED = /Refusing to start the API in production|Invalid configuration/;

/* Each case: settings changed from a complete production configuration, and what the refusal names */
const refusals = [
  [
    "a JWT secret shorter than 32 bytes",
    { JWT_SECRET: "only-twenty-chars-xx" },
    /JWT_SECRET must be at least 32 bytes/
  ],
  ["no admin console signing key", { PLATFORM_JWT_SECRET: undefined }, /PLATFORM_JWT_SECRET is required/],
  [
    "the admin console signing key equal to the school one",
    { PLATFORM_JWT_SECRET: "a".repeat(64) },
    /PLATFORM_JWT_SECRET must differ from JWT_SECRET/
  ],
  ["no data encryption key", { DATA_ENCRYPTION_KEY: undefined }, /DATA_ENCRYPTION_KEY is required/],
  ["a short data encryption key", { DATA_ENCRYPTION_KEY: "abcd" }, /DATA_ENCRYPTION_KEY must be 32 bytes/],
  ["files on the container's disk", { STORAGE_DRIVER: "local" }, /STORAGE_DRIVER=local keeps uploads/],
  ["S3 without a bucket", { S3_BUCKET: undefined }, /STORAGE_DRIVER=s3 requires S3_BUCKET/],
  ["console email", { EMAIL_DRIVER: "console" }, /EMAIL_DRIVER=console sends no email/],
  ["SMTP without a URL", { SMTP_URL: undefined }, /EMAIL_DRIVER=smtp requires SMTP_URL/],
  ["memory SMS", { SMS_DRIVER: "memory" }, /SMS_DRIVER=memory sends no SMS/],
  ["the HTTP SMS driver without a URL", { SMS_HTTP_URL: undefined }, /SMS_DRIVER=http requires SMS_HTTP_URL/],
  ["MSG91 without its auth key", { SMS_DRIVER: "msg91" }, /SMS_DRIVER=msg91 requires MSG91_AUTH_KEY/],
  ["console WhatsApp", { WHATSAPP_DRIVER: "console" }, /WHATSAPP_DRIVER=console sends no WhatsApp message/],
  ["WhatsApp without the app secret", { WHATSAPP_DRIVER: "meta" }, /WHATSAPP_DRIVER=meta requires WHATSAPP_APP_SECRET/],
  ["no APP_URL (it would default to localhost)", { APP_URL: undefined }, /APP_URL is required/],
  ["APP_URL on localhost", { APP_URL: "http://localhost:3000" }, /APP_URL points at this machine/],
  ["WEB_APP_URL without https", { WEB_APP_URL: "http://app.school.example" }, /WEB_APP_URL must use https/],
  ["no ALLOWED_ORIGINS", { ALLOWED_ORIGINS: undefined }, /ALLOWED_ORIGINS is required/],
  ["TRUST_PROXY_HOPS not stated", { TRUST_PROXY_HOPS: undefined }, /TRUST_PROXY_HOPS is required/],
  [
    "a number that does not parse",
    { RATE_LIMIT_MAX: "3OO" },
    /RATE_LIMIT_MAX must be a whole number of 1 or more \(got "3OO"\)/
  ],
  ["a rate limit of 0", { RATE_LIMIT_USER_MAX: "0" }, /RATE_LIMIT_USER_MAX must be a whole number of 1 or more/],
  ["an unknown driver", { SMS_DRIVER: "bogus" }, /SMS_DRIVER must be one of msg91, http, off, console, memory/],
  ["a misspelt NODE_ENV", { NODE_ENV: "prodution" }, /NODE_ENV must be one of development, test, production/],
  ["the mock payment gateway", { PAYMENT_PROVIDER: "mock" }, /PAYMENT_PROVIDER=mock is not allowed in production/]
];

describe("configuration: unsafe production settings are refused at start-up (AUD-006)", () => {
  const runs = new Map();
  const run = overrides => {
    const key = JSON.stringify(Object.entries(overrides));
    if (!runs.has(key)) runs.set(key, startProcess("src/server.js", productionEnv(overrides)));
    return runs.get(key);
  };

  it("starts every case at once", async () => {
    await Promise.all(refusals.map(([, overrides]) => run(overrides)));
  });

  for (const [what, overrides, message] of refusals) {
    it(`refuses ${what}`, async () => {
      const result = await run(overrides);
      assert.notEqual(result.code, 0);
      assert.match(result.output, REFUSED);
      assert.match(result.output, message);
    });
  }

  it("reports every problem at once", async () => {
    const result = await run({ JWT_SECRET: "short-secret-value", EMAIL_DRIVER: "console", APP_URL: undefined });
    for (const message of [/JWT_SECRET/, /EMAIL_DRIVER=console/, /APP_URL is required/])
      assert.match(result.output, message);
  });

  it("accepts the explicit exceptions: local storage on one host, SMS off, and the development stack's settings", async () => {
    const accepted = await Promise.all([
      run({ STORAGE_DRIVER: "local", ALLOW_LOCAL_STORAGE: "true" }),
      run({ SMS_DRIVER: "off", SMS_HTTP_URL: undefined }),
      run({
        ALLOW_DEVELOPMENT_SETTINGS: "true",
        EMAIL_DRIVER: "console",
        SMS_DRIVER: "console",
        APP_URL: "http://localhost:3000",
        WEB_APP_URL: "http://localhost:5173",
        ALLOWED_ORIGINS: undefined
      })
    ]);
    for (const result of accepted) assert.doesNotMatch(result.output, REFUSED);
    assert.match(accepted[2].output, /ALLOW_DEVELOPMENT_SETTINGS=true: a production safeguard is turned off/);
    assert.match(accepted[0].output, /ALLOW_LOCAL_STORAGE=true: a production safeguard is turned off/);
  });

  it("a number that does not parse stops every process, not only production", async () => {
    const result = await new Promise(resolve =>
      execFile(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `await import(${JSON.stringify(path.join(ROOT, "src/common/config/env.config.js"))})`
        ],
        {
          cwd: os.tmpdir(),
          env: {
            PATH: process.env.PATH,
            NODE_ENV: "development",
            DATABASE_URL: "postgres://x@127.0.0.1:1/x",
            MONGO_URI: "mongodb://127.0.0.1:1/x",
            JWT_SECRET: "x",
            PORT: "abc"
          }
        },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: stdout + stderr })
      )
    );
    assert.notEqual(result.code, 0);
    assert.match(result.output, /PORT must be a whole number of 0 or more \(got "abc"\)/);
  });
});

/* The API document lists every endpoint with its permission and roles: off in production
   unless API_DOCS=on, on in development and tests (AUD-129, AUD-146) */
describe("configuration: API documentation in production", () => {
  const served = apiDocs =>
    new Promise((resolve, reject) => {
      const script = `
        const { default: app } = await import(${JSON.stringify(path.join(ROOT, "src/app.js"))});
        const server = app.listen(0, "127.0.0.1");
        await new Promise(ready => server.once("listening", ready));
        const base = "http://127.0.0.1:" + server.address().port;
        const status = {};
        for (const p of ["/api/v1/openapi.json", "/api/docs", "/health"]) status[p] = (await fetch(base + p)).status;
        console.log("RESULT " + JSON.stringify(status));
        process.exit(0);`;
      execFile(
        process.execPath,
        ["--input-type=module", "-e", script],
        {
          cwd: os.tmpdir(),
          env: productionEnv({ REDIS_URL: undefined, ACCESS_LOG: "off", LOG_LEVEL: "silent", API_DOCS: apiDocs })
        },
        (error, stdout, stderr) => {
          const line = stdout.split("\n").find(l => l.startsWith("RESULT "));
          if (error || !line) return reject(new Error(`${error?.message}\n${stdout}\n${stderr}`));
          resolve(JSON.parse(line.slice(7)));
        }
      );
    });

  it("are not served by default, and are with API_DOCS=on", async () => {
    const [byDefault, on] = await Promise.all([served(undefined), served("on")]);
    assert.notEqual(byDefault["/api/v1/openapi.json"], 200);
    assert.equal(byDefault["/api/docs"], 404);
    assert.equal(byDefault["/health"], 200);
    assert.equal(on["/api/v1/openapi.json"], 200);
    assert.equal(on["/api/docs"], 200);
  });
});
