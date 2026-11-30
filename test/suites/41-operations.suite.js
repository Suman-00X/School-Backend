import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import pg from "pg";
import { h, request } from "../helpers/harness.js";

/* Operations: HTTP server timing behind a proxy (AUD-075) */
describe("operations: HTTP server timeouts", () => {
  it("keeps idle connections longer than a load balancer does, and tells the client", async () => {
    const { applyServerTimeouts } = await import("../../src/common/http/serverTimeouts.js");
    const { default: app } = await import("../../src/app.js");
    const server = app.listen(0, "127.0.0.1");
    try {
      const applied = applyServerTimeouts(server);
      assert.deepEqual(applied, { keepAliveTimeoutMs: 65_000, headersTimeoutMs: 66_000, requestTimeoutMs: 120_000 });
      assert.equal(server.keepAliveTimeout, 65_000);
      assert.ok(server.headersTimeout > server.keepAliveTimeout);
      await new Promise(resolve => server.once("listening", resolve));
      const headers = await new Promise((resolve, reject) => {
        http
          .get(
            {
              host: "127.0.0.1",
              port: server.address().port,
              path: "/health",
              agent: new http.Agent({ keepAlive: true })
            },
            res => {
              res.resume();
              resolve(res.headers);
            }
          )
          .on("error", reject);
      });
      /* Node's default (5 s) made balancers with a 60 s idle timeout hit closed sockets */
      assert.match(headers["keep-alive"], /timeout=65/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("keeps the headers timeout above the keep-alive timeout whatever is configured", async () => {
    const { applyServerTimeouts } = await import("../../src/common/http/serverTimeouts.js");
    const fake = {};
    const applied = applyServerTimeouts(fake, {
      keepAliveTimeoutMs: 90_000,
      headersTimeoutMs: 10_000,
      requestTimeoutMs: 300_000
    });
    assert.equal(applied.headersTimeoutMs, 91_000);
    assert.equal(fake.requestTimeout, 300_000);
    assert.ok(h.base, "the harness API is up");
  });
});

/* Migrations across school databases (AUD-019): lock, time limits, out-of-order detection,
   stop on the first failing school, and the version gate */
describe("operations: migrations", () => {
  const folderWith = async (extra, { atEnd = true } = {}) => {
    const { TENANT_MIGRATIONS } = await import("../../src/common/tenancy/migrator.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "school-migrations-"));
    fs.cpSync(TENANT_MIGRATIONS, dir, { recursive: true, filter: source => !source.endsWith("_snapshot.json") });
    const journalPath = path.join(dir, "meta", "_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    for (const entry of extra) {
      fs.writeFileSync(path.join(dir, `${entry.tag}.sql`), entry.sql);
      const row = { idx: journal.entries.length, version: "7", when: entry.when, tag: entry.tag, breakpoints: true };
      if (atEnd) journal.entries.push(row);
      else journal.entries.splice(-1, 0, row);
    }
    fs.writeFileSync(journalPath, JSON.stringify(journal));
    return dir;
  };
  const schoolUrl = async () => (await import("../../src/common/tenancy/adminUrls.js")).adminUrlFor("school_tst");
  const lastWhen = async () => {
    const { expectedVersion, TENANT_MIGRATIONS } = await import("../../src/common/tenancy/migrator.js");
    return expectedVersion(TENANT_MIGRATIONS).when;
  };
  const history = async () =>
    Number((await h.pool.query("SELECT count(*) FROM drizzle.__drizzle_migrations")).rows[0].count);
  const hasColumn = async name =>
    (
      await h.pool.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = $1", [
        name
      ])
    ).rowCount === 1;
  const settings = { lockTimeout: "1s", statementTimeout: "1min", lockWaitSeconds: 10 };

  it("fails, naming it, on a migration older than the newest applied one (drizzle would skip it)", async () => {
    const { migrateDatabase } = await import("../../src/common/tenancy/migrator.js");
    const when = (await lastWhen()) - 1;
    for (const atEnd of [true, false]) {
      const dir = await folderWith(
        [{ tag: "9998_from_a_branch", when, sql: 'ALTER TABLE "users" ADD COLUMN "branch_col" integer;' }],
        {
          atEnd
        }
      );
      const before = await history();
      await assert.rejects(migrateDatabase(await schoolUrl(), dir, settings), /9998_from_a_branch was never applied/);
      assert.equal(await history(), before);
      assert.equal(await hasColumn("branch_col"), false);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives up within the lock timeout when a long transaction holds the table, changing nothing", async () => {
    const { migrateDatabase } = await import("../../src/common/tenancy/migrator.js");
    const dir = await folderWith([
      {
        tag: "9999_lock_probe",
        when: (await lastWhen()) + 1000,
        sql: 'ALTER TABLE "users" ADD COLUMN "lock_probe" integer;'
      }
    ]);
    const blocker = await h.pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT 1 FROM users LIMIT 1");
      const before = await history();
      const started = Date.now();
      await assert.rejects(migrateDatabase(await schoolUrl(), dir, settings), /9999_lock_probe: .*lock.*lock_timeout/s);
      assert.ok(Date.now() - started < 5_000, `took ${Date.now() - started} ms`);
      assert.equal(await history(), before);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    assert.equal(await hasColumn("lock_probe"), false);

    /* Two runs at once: the second waits for the first's lock, then finds nothing to do */
    const runs = await Promise.all([1, 2].map(async () => migrateDatabase(await schoolUrl(), dir, settings)));
    assert.deepEqual(runs.map(run => run.applied.length).sort(), [0, 1]);
    assert.equal(await hasColumn("lock_probe"), true);
    await h.pool.query('ALTER TABLE "users" DROP COLUMN "lock_probe"');
    await h.pool.query("DELETE FROM drizzle.__drizzle_migrations WHERE created_at = $1", [(await lastWhen()) + 1000]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("stops at the first failing school by default and reports every school", async () => {
    const { migrateAllTenants } = await import("../../src/common/tenancy/provisioning.js");
    /* OTH (first by code) loses one applied migration from its history: inconsistent */
    const { rows } = await h.otherPool.query(
      "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at LIMIT 1 OFFSET 10"
    );
    await h.otherPool.query("DELETE FROM drizzle.__drizzle_migrations WHERE created_at = $1", [rows[0].created_at]);
    try {
      const stopped = await migrateAllTenants();
      assert.deepEqual(
        stopped.map(r => [r.code, r.status]),
        [
          ["OTH", "failed"],
          ["TST", "not-run"]
        ]
      );
      assert.match(stopped[0].error, /never applied but is older/);
      const all = await migrateAllTenants({ continueOnError: true });
      assert.deepEqual(
        all.map(r => [r.code, r.status]),
        [
          ["OTH", "failed"],
          ["TST", "up-to-date"]
        ]
      );
      const canary = await migrateAllTenants({ only: ["tst"] });
      assert.deepEqual(
        canary.map(r => [r.code, r.status]),
        [["TST", "up-to-date"]]
      );
    } finally {
      await h.otherPool.query("INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)", [
        rows[0].hash,
        rows[0].created_at
      ]);
    }
    assert.deepEqual(
      (await migrateAllTenants()).map(r => r.status),
      ["up-to-date", "up-to-date"]
    );
  });

  it("refuses a school whose database is behind the code (503), and serves the others", async () => {
    const { resetSchemaChecks } = await import("../../src/common/tenancy/schemaGate.js");
    const { rows } = await h.otherPool.query(
      "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1"
    );
    await h.otherPool.query("DELETE FROM drizzle.__drizzle_migrations WHERE created_at = $1", [rows[0].created_at]);
    resetSchemaChecks();
    try {
      const behind = await request("GET", "/api/v1/academics/academic-years", { as: h.tokens.otherAdmin });
      assert.equal(behind.status, 503);
      assert.match(behind.body.message, /being upgraded/);
      assert.equal(behind.body.error.code, "SERVICE_UNAVAILABLE");
      const fine = await request("GET", "/api/v1/academics/academic-years");
      assert.equal(fine.status, 200);
    } finally {
      await h.otherPool.query("INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)", [
        rows[0].hash,
        rows[0].created_at
      ]);
      resetSchemaChecks();
    }
    const again = await request("GET", "/api/v1/academics/academic-years", { as: h.tokens.otherAdmin });
    assert.equal(again.status, 200);
  });
});

/* The migration safety linter that CI runs (AUD-019) */
describe("operations: migration linter", () => {
  const ROOT = path.resolve(import.meta.dirname, "../..");
  const lint = (...extra) =>
    new Promise(resolve => {
      execFile(process.execPath, [path.join(ROOT, "scripts/lint-migrations.js"), ...extra], (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, output: stdout + stderr })
      );
    });
  const withMigration = (sql, { when } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "school-lint-"));
    const folder = path.join(dir, "migrations");
    fs.cpSync(path.join(ROOT, "migrations"), folder, {
      recursive: true,
      filter: source => !source.endsWith("_snapshot.json")
    });
    const journalPath = path.join(folder, "meta", "_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    const last = journal.entries.at(-1);
    const tag = `${String(journal.entries.length).padStart(4, "0")}_new_change`;
    journal.entries.push({
      idx: journal.entries.length,
      version: "7",
      when: when ?? last.when + 1000,
      tag,
      breakpoints: true
    });
    fs.writeFileSync(journalPath, JSON.stringify(journal));
    fs.writeFileSync(path.join(folder, `${tag}.sql`), sql);
    return { folder, dir, tag };
  };

  it("passes on the repository (existing migrations are in the baseline)", async () => {
    const result = await lint();
    assert.equal(result.code, 0, result.output);
  });

  it("refuses an unsafe new migration and names the rules", async () => {
    const { folder, dir } = withMigration(
      'ALTER TABLE "users" ADD COLUMN "nickname" text NOT NULL;--> statement-breakpoint\nCREATE INDEX "users_nickname_idx" ON "users" USING btree ("nickname");--> statement-breakpoint\nALTER TABLE "invoices" DROP COLUMN "notes";'
    );
    const result = await lint("--folder", folder);
    assert.equal(result.code, 1);
    for (const rule of ["not-null-no-default", "index-not-concurrent", "drop-column", "lock-timeout"]) {
      assert.match(result.output, new RegExp(`\\[${rule}\\]`));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("accepts new tables, a lock timeout, and exceptions written down with a reason", async () => {
    const { folder, dir } = withMigration(
      [
        "SET LOCAL lock_timeout = '5s';",
        "-- migration-lint: allow index-not-concurrent -- users is small in every school (under 5,000 rows)",
        'CREATE TABLE "nicknames" ("id" uuid PRIMARY KEY, "user_id" uuid NOT NULL, "name" text NOT NULL);',
        'ALTER TABLE "nicknames" ADD CONSTRAINT "nicknames_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id");',
        'CREATE INDEX "nicknames_user_idx" ON "nicknames" USING btree ("user_id");',
        'ALTER TABLE "users" ADD COLUMN "nickname_id" uuid;',
        'CREATE INDEX IF NOT EXISTS "users_nickname_idx" ON "users" USING btree ("nickname_id");'
      ].join("--> statement-breakpoint\n")
    );
    const result = await lint("--folder", folder);
    assert.equal(result.code, 0, result.output);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("refuses a migration older than the last one, and an edited released migration", async () => {
    const older = withMigration("SELECT 1;", { when: 1 });
    const result = await lint("--folder", older.folder);
    assert.equal(result.code, 1);
    assert.match(result.output, /timestamp is not newer/);
    fs.rmSync(older.dir, { recursive: true, force: true });

    const edited = withMigration("SELECT 1;");
    fs.appendFileSync(path.join(edited.folder, "0003_homework.sql"), "\n-- edited\n");
    const changed = await lint("--folder", edited.folder);
    assert.equal(changed.code, 1);
    assert.match(changed.output, /0003_homework\.sql: edited after release/);
    fs.rmSync(edited.dir, { recursive: true, force: true });
  });
});

/* The API's least-privilege database role (AUD-041) */
describe("operations: least-privilege database role", () => {
  it("reads and writes rows, but cannot change tables, switch the ledger guards off, truncate or create databases", async () => {
    const { createRuntimeRole, grantRuntimeRole, privilegeProblems } =
      await import("../../src/common/tenancy/roles.js");
    const { adminUrlFor } = await import("../../src/common/tenancy/adminUrls.js");
    const ownerUrl = adminUrlFor("school_tst");
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await createRuntimeRole(owner, "school_probe", "probe-pass-1");
    await grantRuntimeRole(owner, "school_probe");
    const app = new pg.Client({ connectionString: ownerUrl.replace(/\/\/[^@]+@/, "//school_probe:probe-pass-1@") });
    await app.connect();
    try {
      assert.deepEqual(await privilegeProblems(app), []);
      assert.ok((await privilegeProblems(owner)).some(problem => /superuser/.test(problem)));

      await app.query("BEGIN");
      await app.query("SELECT count(*) FROM students");
      await app.query("UPDATE users SET first_name = first_name WHERE id = $1", [h.admin.id]);
      await app.query("ROLLBACK");

      const refused = async sql => {
        await app.query("BEGIN");
        try {
          await assert.rejects(app.query(sql), error => ["42501"].includes(error.code), sql);
        } finally {
          await app.query("ROLLBACK");
        }
      };
      await refused("DROP TABLE students");
      await refused("ALTER TABLE journal_entries DISABLE TRIGGER ALL");
      await refused("TRUNCATE stock_movements");
      await refused("TRUNCATE journal_lines");
      await refused("SET LOCAL session_replication_role = replica");
      await refused("CREATE TABLE intruder (id int)");
      await assert.rejects(app.query("CREATE DATABASE intruder"), error => error.code === "42501");
      /* The version gate can read the history */
      const { rows } = await app.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
      assert.ok(rows[0].n > 0);
      /* TEST_DB_ROLE=app npm test: the API itself runs as such a role */
      if (process.env.TEST_DB_ROLE === "app") {
        const { sql } = await import("drizzle-orm");
        const { rows: who } = await h.inSchool(() =>
          h.modules.tenancy.tenantDb().execute(sql`SELECT current_user AS u`)
        );
        assert.equal(who[0].u, "school_app");
      }
    } finally {
      await app.end();
      await owner.query("DROP OWNED BY school_probe").catch(() => {});
      await owner.end();
    }
  });
});

/* Log retention (AUD-023): CERT-In expects 180 days of logs */
describe("operations: access-log retention", () => {
  it("keeps 180 days of access-log files by default and deletes older ones", async () => {
    const { default: env } = await import("../../src/common/config/env.config.js");
    const { dailyFiles } = await import("../../src/common/logging/accessLog.js");
    assert.equal(env.accessLog.retentionDays, 180);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "school-access-"));
    const day = ago => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    for (const ago of [1, 179, 181, 400]) fs.writeFileSync(path.join(dir, `access-${day(ago)}.log`), "{}\n");
    dailyFiles({ dir, retentionDays: env.accessLog.retentionDays });
    const left = fs.readdirSync(dir).sort();
    assert.ok(left.includes(`access-${day(1)}.log`) && left.includes(`access-${day(179)}.log`));
    assert.ok(!left.includes(`access-${day(181)}.log`) && !left.includes(`access-${day(400)}.log`));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("refuses to start in production with file logs kept less than 180 days", async () => {
    const ROOT = path.resolve(import.meta.dirname, "../..");
    const start = days =>
      new Promise(resolve => {
        execFile(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `await import(${JSON.stringify(path.join(ROOT, "src/common/config/env.config.js"))}); console.log("started")`
          ],
          {
            cwd: os.tmpdir(),
            env: {
              PATH: process.env.PATH,
              NODE_ENV: "production",
              ACCESS_LOG: "file",
              ACCESS_LOG_RETENTION_DAYS: String(days),
              DATABASE_URL: "postgres://x@127.0.0.1:1/x",
              MONGO_URI: "mongodb://127.0.0.1:1/x",
              JWT_SECRET: "x"
            }
          },
          (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: stdout + stderr })
        );
      });
    const short = await start(14);
    assert.notEqual(short.code, 0);
    assert.match(short.output, /at least 180 in production/);
    assert.equal((await start(180)).code, 0);
    assert.equal((await start(0)).code, 0);
  });
});
