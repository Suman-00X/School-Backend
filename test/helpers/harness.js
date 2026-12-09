import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import jwt from "jsonwebtoken";
import pg from "pg";
import { startInMemoryDatabases } from "../../scripts/lib/inMemoryDatabases.js";
import { traceState } from "./suite-plan.js";
import { assertLocalConnections } from "./test-env.js";

/* One running API + databases shared by every suite (see test/e2e.test.js) */
export const h = {
  /* filled by startHarness() */
  base: null,
  pool: null,
  schema: null,
  tenant: null,
  otherTenant: null,
  admin: null,
  tokens: traceState({}, "h.tokens"),
  modules: {}
};

/* Values created by earlier suites, read by later ones (suites run in order) */
export const world = traceState({}, "world");

let databases;
let server;
let storageDir;

/* The databases and the environment, before anything loads src/common/config/env.config.js:
   test/e2e.test.js awaits this before it imports the suites, since some suites import app
   modules (and with them the configuration, read once) at load time (AUD-092) */
let prepared = null;
export const prepareHarness = () => (prepared ??= prepare());

const prepare = async () => {
  databases = await startInMemoryDatabases();
  storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "school-files-"));

  /* TEST_DB_ROLE=app: the API connects as a least-privilege role, as in production; school
     creation and migrations use the owner (POSTGRES_ADMIN_URL), which grants it row rights */
  let runtimeUrl = databases.databaseUrl;
  if (process.env.TEST_DB_ROLE === "app") {
    const { createRuntimeRole } = await import("../../src/common/tenancy/roles.js");
    const admin = new pg.Client({ connectionString: databases.adminUrl });
    await admin.connect();
    await createRuntimeRole(admin, "school_app", "school-app-test");
    await admin.end();
    runtimeUrl = databases.databaseUrl.replace("//postgres:postgres@", "//school_app:school-app-test@");
    process.env.DATABASE_APP_ROLE = "school_app";
  }

  Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: runtimeUrl,
    POSTGRES_ADMIN_URL: databases.adminUrl,
    MONGO_URI: databases.mongoUri,
    JWT_SECRET: "test-secret",
    EMAIL_DRIVER: "memory",
    SMS_DRIVER: "memory",
    PAYMENT_PROVIDER: "mock",
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: storageDir,
    RATE_LIMIT_MAX: "100000",
    RATE_LIMIT_USER_MAX: "100000",
    AUTH_RATE_LIMIT_MAX: "100000",
    /* The lockout the auth suites expect, whatever a developer's .env says */
    AUTH_MAX_FAILED_LOGINS: "5",
    AUTH_LOCKOUT_MINUTES: "15",
    METRICS_TOKEN: "test-metrics-token",
    /* The suites take registers on fixed 2026 dates, long past: alert on them all (suite 36
       checks the real window) */
    ABSENCE_ALERT_MAX_AGE_DAYS: "100000"
  });
  delete process.env.REDIS_URL;
  assertLocalConnections();
};

export const startHarness = async () => {
  await prepareHarness();

  const { startInfrastructure } = await import("../../src/bootstrap.js");
  await startInfrastructure();

  /* The platform registry, then two schools, each with its own databases */
  const tenancy = await import("../../src/common/tenancy/context.js");
  const provisioning = await import("../../src/common/tenancy/provisioning.js");
  await provisioning.migratePlatformDatabase();
  const tst = await provisioning.provisionTenant({ code: "TST", name: "Test School" });
  const oth = await provisioning.provisionTenant({ code: "OTH", name: "Other School" });
  h.tenant = tst.profile;
  h.otherTenant = oth.profile;
  h.inSchool = fn => tenancy.runInTenant(h.tenant.id, fn);
  /* Raw SQL against the test school's own database (as the owner) */
  const { schoolAdminUrl } = await import("../../src/common/tenancy/adminUrls.js");
  h.pool = new pg.Pool({ connectionString: schoolAdminUrl(tst.record), max: 4 });
  h.otherPool = new pg.Pool({ connectionString: schoolAdminUrl(oth.record), max: 2 });
  h.platformPool = new pg.Pool({ connectionString: databases.databaseUrl, max: 2 });
  h.modules.tenancy = tenancy;
  h.schema = await import("../../src/database.schema.js");
  h.modules.jobs = await import("../../src/common/jobs/queue.js");
  h.modules.outbox = (await import("../../src/common/messaging/outbox.js")).outbox;
  h.modules.gateway = await import("../../src/common/payments/gateway.js");
  await import("../../src/common/audit/auditLog.model.js");

  const app = (await import("../../src/app.js")).default;
  server = app.listen(0, "127.0.0.1");
  if (process.env.ROUTE_COVERAGE) recordRoutes(server);
  await new Promise(resolve => server.once("listening", resolve));
  h.base = `http://127.0.0.1:${server.address().port}`;

  /* Mongoose models on the test school's own MongoDB database (tests read them directly) */
  const { modelOn } = await import("../../src/common/database/mongo.js");
  const schoolMongo = await h.inSchool(() => tenancy.tenantMongo());
  h.model = name => modelOn(schoolMongo, name);
  h.modules.AuditLog = h.model("AuditLog");

  const { db } = await import("../../src/common/database/postgres.js");
  [h.admin] = await h.inSchool(() =>
    db
      .insert(h.schema.users)
      .values({ tenantId: h.tenant.id, firstName: "Ada", lastName: "Admin", email: "admin@test.school", role: "ADMIN" })
      .returning()
  );

  h.tokens.admin = tokenFor(h.admin.id, "ADMIN");
  /* The other school's administrator lives in the other school's own database */
  const [otherAdmin] = await tenancy.runInTenant(h.otherTenant.id, () =>
    db
      .insert(h.schema.users)
      .values({
        tenantId: h.otherTenant.id,
        firstName: "Otto",
        lastName: "Admin",
        email: "admin@other.school",
        role: "ADMIN"
      })
      .returning()
  );
  h.tokens.otherAdmin = tokenFor(otherAdmin.id, "ADMIN", h.otherTenant.id);

  /* Both admins were written directly: list them in the login directory, as the scripts do */
  h.modules.accountDirectory = (await import("../../src/modules/users/accounts/index.js")).accountDirectory;
  await h.modules.accountDirectory.rebuildAll();
};

/* ROUTE_COVERAGE=<file>: every answer's route template and status, written at the end
   (npm run test:e2e -- --route-coverage; test/helpers/route-coverage.js reports the routes no
   test ever got a success from, AUD-093) */
const answered = new Map();
const recordRoutes = httpServer =>
  httpServer.prependListener("request", (req, res) =>
    res.once("finish", () => {
      const key = `${req.method} ${req.routePattern ?? "unmatched"}`;
      const statuses = answered.get(key) ?? {};
      statuses[res.statusCode] = (statuses[res.statusCode] ?? 0) + 1;
      answered.set(key, statuses);
    })
  );

export const stopHarness = async () => {
  if (process.env.ROUTE_COVERAGE)
    fs.writeFileSync(process.env.ROUTE_COVERAGE, JSON.stringify(Object.fromEntries(answered), null, 1));
  await (await import("./seeded-school.js")).closeSeededSchool();
  server?.close();
  await h.pool?.end();
  await h.otherPool?.end();
  await h.platformPool?.end();
  const { stopInfrastructure } = await import("../../src/bootstrap.js");
  await stopInfrastructure();
  await databases?.stop();
  fs.rmSync(storageDir, { recursive: true, force: true });
};

export const tokenFor = (userId, role, tenantId = h.tenant.id) =>
  jwt.sign({ userId, tenantId, role, typ: "access", sid: crypto.randomUUID(), iatMs: Date.now() }, "test-secret", {
    expiresIn: "1h"
  });

/* HTTP client. `as` is a token (default admin); null sends no Authorization. */
export const request = async (method, url, { body, as = h.tokens.admin, headers = {}, raw, form } = {}) => {
  const response = await fetch(h.base + url, {
    method,
    headers: {
      ...(!form && { "content-type": "application/json" }),
      ...(as && { authorization: `Bearer ${as}` }),
      ...headers
    },
    body: form ?? raw ?? (body === undefined ? undefined : JSON.stringify(body))
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let json = null;
  if ((response.headers.get("content-type") ?? "").includes("application/json")) json = JSON.parse(buffer.toString());
  /* No response, in any test, may carry password or token hashes */
  assert.doesNotMatch(
    buffer.toString("latin1"),
    /passwordHash|refreshHash|tokenHash|scrypt\$/,
    `${method} ${url} leaked a secret`
  );
  return { status: response.status, headers: response.headers, body: json, buffer };
};

const describeResponse = res => JSON.stringify(res.body ?? res.buffer.toString().slice(0, 300)).slice(0, 1500);

/* await call("POST", url, { body }, 201) -> response body (asserts the status) */
export const call = async (method, url, options = {}, expectedStatus = 200) => {
  const res = await request(method, url, options);
  assert.equal(res.status, expectedStatus, `${method} ${url} -> ${res.status}: ${describeResponse(res)}`);
  return res.body;
};

export const get = (url, options, status) => call("GET", url, options, status);
export const post = (url, body, options = {}, status = 201) => call("POST", url, { ...options, body }, status);
export const patch = (url, body, options = {}, status = 200) => call("PATCH", url, { ...options, body }, status);
export const del = (url, options, status = 200) => call("DELETE", url, options, status);

export const count = async table => Number((await h.pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);

export const uuid = () => crypto.randomUUID();

export const person = key => ({ firstName: `F${key}`, lastName: `L${key}`, email: `${key}@test.school` });

/* Wait for background jobs queued by the requests so far */
export const settleJobs = () => h.modules.jobs.drainJobs();

/* Poll `check` until it returns something truthy, and return that; fail after `timeoutMs`.
   Instead of a fixed sleep (AUD-090): waits exactly as long as the condition needs. */
export const waitFor = async (check, { timeoutMs = 10_000, intervalMs = 10, message = "condition" } = {}) => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) assert.fail(`timed out after ${timeoutMs} ms waiting for ${message}`);
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
};

/* The audit trail is written just after the response: the test school's entry matching
   `filter`, once it is there */
export const auditEntry = filter =>
  waitFor(() => h.modules.AuditLog.findOne({ tenantId: h.tenant.id, ...filter }).lean(), {
    message: `an audit entry ${JSON.stringify(filter)}`
  });

/* Connections of the test school's database waiting for a lock (a request queued behind a
   row lock a test holds) */
export const lockWaiters = async () =>
  Number(
    (
      await h.pool.query(
        "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
      )
    ).rows[0].count
  );

/* Until `count` requests wait for a lock: as many as the school's connection pool lets reach
   the database (TENANT_POOL_MAX), the rest wait for a connection */
export const waitForLockWaiters = async count => {
  const { default: env } = await import("../../src/common/config/env.config.js");
  const reach = Math.min(count, env.tenancy.poolMaxPerTenant);
  await waitFor(async () => (await lockWaiters()) >= reach, { message: `${reach} requests waiting for a lock` });
};
