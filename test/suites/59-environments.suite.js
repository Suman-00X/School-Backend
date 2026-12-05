import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { markerProblem, readMarker } from "../../src/common/config/environment.js";
import { productionEnv, startProcess } from "../helpers/processes.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

/* A platform database of its own on the harness's server: only its comment matters here */
const guardDb = `env_guard_${randomBytes(4).toString("hex")}`;
const adminUrl = () => process.env.POSTGRES_ADMIN_URL;
const urlOf = database => {
  const url = new URL(adminUrl());
  url.pathname = `/${database}`;
  return url.toString();
};
const sql = async (url, text) => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text)).rows;
  } finally {
    await client.end();
  }
};
const mark = comment =>
  sql(adminUrl(), `COMMENT ON DATABASE ${guardDb} IS ${comment === null ? "NULL" : `'${comment}'`}`);

/* MongoDB fails fast: these processes only need to get past (or stop at) PostgreSQL */
const NO_MONGO = "mongodb://127.0.0.1:1/x?serverSelectionTimeoutMS=300";
const developmentEnv = overrides => {
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: "development",
    PORT: "0",
    DATABASE_URL: urlOf(guardDb),
    MONGO_URI: NO_MONGO,
    JWT_SECRET: "x".repeat(40),
    ACCESS_LOG: "off",
    ...overrides
  };
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete env[key];
  return env;
};
const start = env => startProcess("src/server.js", env, { timeoutMs: 15_000 });
const PASSED_MARKER = /Platform database connected/;

const script = (args, env) =>
  new Promise(resolve =>
    execFile(
      process.execPath,
      [path.join(ROOT, "scripts/db-environment.js"), ...args],
      { cwd: os.tmpdir(), env: developmentEnv({ POSTGRES_ADMIN_URL: adminUrl(), ...env }) },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: stdout + stderr })
    )
  );

describe("environments: APP_ENV against the platform database's environment marker (AUD-018)", () => {
  before(async () => {
    await sql(adminUrl(), `CREATE DATABASE ${guardDb}`);
  });
  after(async () => {
    await sql(adminUrl(), `DROP DATABASE IF EXISTS ${guardDb} WITH (FORCE)`);
  });

  it("decides from the marker and APP_ENV alone", () => {
    assert.equal(readMarker("school_environment=production"), "production");
    assert.equal(readMarker("Platform registry. school_environment=staging"), "staging");
    assert.equal(readMarker(null), null);
    const cases = [
      ["development", null, true],
      ["test", null, true],
      ["development", "development", true],
      ["production", "production", true],
      ["staging", "staging", true],
      ["development", "production", false],
      ["production", "development", false],
      ["staging", "production", false],
      ["production", null, false],
      ["staging", null, false]
    ];
    for (const [appEnv, marker, ok] of cases) {
      assert.equal(markerProblem({ appEnv, marker, database: "p" }) === null, ok, `${appEnv} on ${marker}`);
    }
    /* Operator scripts accept an empty, unmarked server */
    assert.equal(markerProblem({ appEnv: "production", marker: null, database: "p", requireMarker: false }), null);
    assert.ok(markerProblem({ appEnv: "development", marker: "production", database: "p", requireMarker: false }));
  });

  it("development code refuses a database marked production", async () => {
    await mark("school_environment=production");
    const run = await start(developmentEnv());
    assert.notEqual(run.code, 0);
    assert.match(
      run.output,
      /Refusing to start: the platform database "env_guard_\w+" is marked school_environment=production/
    );
    assert.match(run.output, /APP_ENV=development/);
  });

  it("production refuses a database marked development, and an unmarked one", async () => {
    await mark("school_environment=development");
    const marked = await start(productionEnv({ DATABASE_URL: urlOf(guardDb), MONGO_URI: NO_MONGO }));
    assert.notEqual(marked.code, 0);
    assert.match(
      marked.output,
      /is marked school_environment=development, but this process runs with APP_ENV=production/
    );

    await mark(null);
    const unmarked = await start(productionEnv({ DATABASE_URL: urlOf(guardDb), MONGO_URI: NO_MONGO }));
    assert.notEqual(unmarked.code, 0);
    assert.match(unmarked.output, /has no environment marker; APP_ENV=production needs one/);
    assert.match(unmarked.output, /db-environment\.js --set production/);
  });

  it("a matching marker passes: staging on staging, development on development or unmarked", async () => {
    await mark("school_environment=staging");
    const staging = await start(
      productionEnv({ APP_ENV: "staging", DATABASE_URL: urlOf(guardDb), MONGO_URI: NO_MONGO })
    );
    assert.match(staging.output, PASSED_MARKER);
    assert.doesNotMatch(staging.output, /Refusing to start/);

    await mark("school_environment=development");
    assert.match((await start(developmentEnv())).output, PASSED_MARKER);
    await mark(null);
    assert.match((await start(developmentEnv())).output, PASSED_MARKER);
  });

  it("APP_ENV staging or production needs NODE_ENV=production", async () => {
    const run = await start(developmentEnv({ APP_ENV: "production" }));
    assert.notEqual(run.code, 0);
    assert.match(run.output, /APP_ENV=production needs NODE_ENV=production/);
  });

  it("db-environment.js marks deliberately: same APP_ENV for --set, --force to change, --ensure never changes", async () => {
    await mark(null);
    const wrongEnv = await script(["--set", "production"]);
    assert.notEqual(wrongEnv.code, 0);
    assert.match(wrongEnv.output, /needs APP_ENV=production/);

    const set = await script(["--set", "development"]);
    assert.equal(set.code, 0, set.output);
    assert.match((await script(["--show"])).output, /school_environment=development; APP_ENV=development/);

    const change = await script(["--set", "test"], { NODE_ENV: "test" });
    assert.notEqual(change.code, 0);
    assert.match(change.output, /add --force to change it/);
    assert.equal((await script(["--set", "test", "--force"], { NODE_ENV: "test" })).code, 0);

    const ensure = await script(["--ensure"]);
    assert.notEqual(ensure.code, 0);
    assert.match(ensure.output, /marked school_environment=test/);
    await mark(null);
    assert.equal((await script(["--ensure"])).code, 0);
    assert.match((await script(["--show"])).output, /school_environment=development/);
  });
});

describe("environments: staging and production never run as the database owner (AUD-018, AUD-041)", () => {
  it("refuses a DATABASE_URL whose role is an owner role (the development project's *_owner)", async () => {
    const run = await startProcess(
      "src/server.js",
      productionEnv({ DATABASE_URL: "postgres://neondb_owner:pw@127.0.0.1:1/school_platform" })
    );
    assert.notEqual(run.code, 0);
    assert.match(run.output, /DATABASE_URL connects as neondb_owner, a database owner role/);
  });

  it("refuses the same role as POSTGRES_ADMIN_URL, also in staging", async () => {
    const run = await startProcess(
      "src/server.js",
      productionEnv({ APP_ENV: "staging", POSTGRES_ADMIN_URL: "postgres://x@127.0.0.1:1/postgres" })
    );
    assert.notEqual(run.code, 0);
    assert.match(run.output, /DATABASE_URL connects as x, the owner role of POSTGRES_ADMIN_URL/);
  });

  it("the development compose stack (production image, APP_ENV=development) is not held to it", async () => {
    const run = await startProcess(
      "src/server.js",
      productionEnv({ APP_ENV: "development", DATABASE_URL: "postgres://school_owner@127.0.0.1:1/school_platform" })
    );
    assert.doesNotMatch(run.output, /owner role/);
  });
});
