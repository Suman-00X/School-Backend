/* Backup and restore drill on throwaway servers it starts itself: never on real databases.

     npm run backup:drill                 # = node scripts/backup-drill.js --demo
     node scripts/backup-drill.js [--pg-bin /usr/lib/postgresql/18/bin] [--mongo-tools-bin DIR]
                                  [--demo] [--keep] [--work DIR] [--report FILE]

   1. Starts its own PostgreSQL cluster (initdb + pg_ctl from --pg-bin / PG_BIN / PATH) on a
      free port, and an in-memory MongoDB (dev dependency mongodb-memory-server).
   2. Provisions three schools with the product's own provisioning code (one on its "own"
      database), with accounts, uploaded files and, with --demo, the full demo data set.
   3. Fingerprints every table (row count + checksum of the rows), every MongoDB collection
      (document count + checksum of the documents) and every file; marks the registry
      school_environment=development (the drill runs as APP_ENV=development).
   4. scripts/backup.sh, then --verify.
   5. Wipes everything (drops the databases, deletes the files) and runs scripts/restore.sh
      on the empty server; compares every fingerprint; runs scripts/migrate.js; starts the
      API and checks /ready and a sign-in. The restored registry carries no environment
      marker (a dump has none).
   5b. Region move rehearsal: restores the same backup with --relocate onto a SECOND empty
      PostgreSQL + MongoDB (the "new region"), the school on its own database included;
      compares every fingerprint, migrates, starts the API there (/ready, sign-in to the
      relocated school) and checks the first server was not touched.
   6. Restores ONE school and checks the others were not touched; restores a school whose
      registry row was lost; checks that the failure cases fail (unreadable registry, a
      database that cannot be dumped, a damaged backup file, a school gone from the registry).
   7. Environment guard: a registry marked production is refused by the API, migrate.js and
      restore.js running as development; an in-place full restore keeps the target's marker.
   Exits non-zero if any check fails. MongoDB is included only when mongodump and
   mongorestore are installed (otherwise the backup runs with BACKUP_MONGO=off and this is
   said in the summary). Timings are printed (and written as JSON with --report): the restore
   time is a lower bound of the RTO. */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";

const { values: args } = parseArgs({
  options: {
    "pg-bin": { type: "string" },
    "mongo-tools-bin": { type: "string" },
    work: { type: "string" },
    report: { type: "string" },
    demo: { type: "boolean", default: false },
    keep: { type: "boolean", default: false }
  }
});

const ROOT = path.resolve(import.meta.dirname, "..");
const pgBin = args["pg-bin"] ?? process.env.PG_BIN ?? "";
const pgTool = name => (pgBin ? path.join(pgBin, name) : name);
const mongoToolsBin = args["mongo-tools-bin"] ?? process.env.MONGO_TOOLS_BIN ?? "";
const mongoTool = name => (mongoToolsBin ? path.join(mongoToolsBin, name) : name);
const work = path.resolve(args.work ?? fs.mkdtempSync(path.join(os.tmpdir(), "school-drill-")));
fs.mkdirSync(work, { recursive: true });

const checks = [];
const check = (label, ok, detail = "") => {
  checks.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
};
const timings = {};

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/* Children run in the work folder (no .env there) with only the drill's settings */
const runChild = (command, commandArgs, { env = {}, quiet = false, cwd = work, timeoutMs = 0 } = {}) =>
  new Promise(resolve => {
    const child = spawn(command, commandArgs, { cwd, env: { ...drillEnv, ...env }, stdio: "pipe" });
    if (timeoutMs) setTimeout(() => child.kill("SIGKILL"), timeoutMs).unref();
    let output = "";
    let atLineStart = true;
    const collect = chunk => {
      output += chunk;
      if (quiet) return;
      const text = String(chunk);
      process.stdout.write((atLineStart ? "      " : "") + text.replace(/\n(?!$)/g, "\n      "));
      atLineStart = text.endsWith("\n");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("close", code => resolve({ code, output }));
    child.on("error", error => resolve({ code: -1, output: error.message }));
  });

/* Backups are named by the second they start in: never two in one second */
const backupRun = async options => {
  await new Promise(resolve => setTimeout(resolve, 1100));
  return sh("backup.sh", [], options);
};
const sh = (script, scriptArgs, options) =>
  runChild("sh", [path.join(ROOT, "scripts", script), ...scriptArgs], options);

/* macOS: the postmaster refuses to start without a valid locale in the environment */
let drillEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: "C" };
let pgData = null;
let pgData2 = null;
let mongo = null;
let mongo2 = null;
let api = null;

const cleanup = async () => {
  api?.kill("SIGTERM");
  for (const data of [pgData, pgData2].filter(Boolean)) {
    await runChild(pgTool("pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { quiet: true });
  }
  await mongo?.stop();
  await mongo2?.stop();
  if (!args.keep) fs.rmSync(work, { recursive: true, force: true });
  else console.log(`Work folder kept: ${work}`);
};

const hasTool = async name => (await runChild(name, ["--version"], { quiet: true })).code === 0;

/* ---- fingerprints ---- */

const databasesOf = async adminUrl => {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY 1"
    );
    return rows.map(row => row.datname);
  } finally {
    await client.end();
  }
};

/* Per table: row count and an order-independent checksum of the rows' text */
const fingerprint = async url => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows: tables } = await client.query(
      `SELECT n.nspname AS s, c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2`
    );
    const result = {};
    for (const { s, t } of tables) {
      const { rows } = await client.query(
        `SELECT count(*)::int AS n, coalesce(md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))), '') AS h FROM "${s}"."${t}" x`
      );
      result[`${s}.${t}`] = `${rows[0].n}:${rows[0].h}`;
    }
    return result;
  } finally {
    await client.end();
  }
};

const fileFingerprint = dir => {
  const result = {};
  if (!fs.existsSync(dir)) return result;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const relative = path.relative(dir, full);
    if (relative.startsWith(".")) continue;
    result[relative] = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
  }
  return result;
};

const diff = (expected, actual) => {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...keys].filter(key => expected[key] !== actual[key]);
};

/* Per MongoDB collection (every database but the server's own): document count and an
   order-independent checksum of the documents as canonical Extended JSON */
const mongoFingerprint = async uri => {
  const { default: mongoose } = await import("mongoose");
  const { MongoClient, BSON } = mongoose.mongo;
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const result = {};
    const { databases } = await client.db().admin().listDatabases({ nameOnly: true });
    for (const { name } of databases) {
      if (["admin", "local", "config"].includes(name)) continue;
      const db = client.db(name);
      for (const { name: collection } of await db.listCollections({}, { nameOnly: true }).toArray()) {
        if (collection.startsWith("system.")) continue;
        const docs = await db.collection(collection).find({}).toArray();
        const sums = docs.map(doc => createHash("md5").update(BSON.EJSON.stringify(doc)).digest("hex")).sort();
        result[`${name}.${collection}`] = `${docs.length}:${createHash("md5").update(sums.join("")).digest("hex")}`;
      }
    }
    return result;
  } finally {
    await client.close();
  }
};

const startCluster = async dataDir => {
  const port = await freePort();
  const init = await runChild(
    pgTool("initdb"),
    [
      "-D",
      dataDir,
      "-U",
      "drill",
      "--pwfile",
      path.join(work, "pwfile"),
      "--auth=scram-sha-256",
      "-E",
      "UTF8",
      "--locale=C"
    ],
    { quiet: true }
  );
  if (init.code !== 0) throw new Error(`initdb failed: ${init.output}`);
  const start = await runChild(
    pgTool("pg_ctl"),
    [
      "-D",
      dataDir,
      "-l",
      `${dataDir}.log`,
      "-o",
      `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`,
      "-w",
      "start"
    ],
    { quiet: true }
  );
  if (start.code !== 0) throw new Error(`pg_ctl start failed: ${start.output}`);
  return port;
};

/* The API on a set of databases: /ready, then a sign-in; resolves to [ready status, sign-in status] */
const apiCheck = async (env, email) => {
  const apiPort = await freePort();
  api = spawn("node", [path.join(ROOT, "src/server.js")], {
    cwd: work,
    env: { ...drillEnv, ...env, PORT: String(apiPort), SHUTDOWN_READINESS_DELAY_MS: "0" },
    stdio: "ignore"
  });
  let ready = 0;
  for (let i = 0; i < 60 && ready !== 200; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 500));
    ready = await fetch(`http://127.0.0.1:${apiPort}/ready`).then(
      res => res.status,
      () => 0
    );
  }
  const login = await fetch(`http://127.0.0.1:${apiPort}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "Drill12345" })
  }).then(
    res => res.status,
    () => 0
  );
  api.kill("SIGTERM");
  await new Promise(resolve => api.once("exit", resolve));
  api = null;
  return [ready, login];
};

const markerOf = async (url, database) =>
  (
    await sql(url, `SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = '${database}'`)
  )[0]?.c ?? null;

const sql = async (url, text) => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text)).rows;
  } finally {
    await client.end();
  }
};

/* ---- the drill ---- */

const main = async () => {
  /* 1. Servers */
  const password = randomBytes(12).toString("hex");
  fs.writeFileSync(path.join(work, "pwfile"), password, { mode: 0o600 });
  pgData = path.join(work, "pgdata");
  const port = await startCluster(pgData);
  const server = `postgres://drill:${password}@127.0.0.1:${port}`;
  const [version] = await sql(`${server}/postgres`, "SHOW server_version");
  console.log(`Throwaway PostgreSQL ${version.server_version} on 127.0.0.1:${port}, work folder ${work}`);

  const { MongoMemoryServer } = await import("mongodb-memory-server");
  mongo = await MongoMemoryServer.create();
  const mongoTools = (await hasTool(mongoTool("mongodump"))) && (await hasTool(mongoTool("mongorestore")));

  await sql(`${server}/postgres`, "CREATE DATABASE school_platform");
  await sql(`${server}/postgres`, "CREATE DATABASE drill_own_school");
  drillEnv = {
    ...drillEnv,
    DRILL_RUN: "1",
    NODE_ENV: "development",
    LOG_LEVEL: "warn",
    DATABASE_URL: `${server}/school_platform`,
    POSTGRES_ADMIN_URL: `${server}/postgres`,
    MONGO_URI: mongo.getUri("school_platform"),
    JWT_SECRET: randomBytes(24).toString("hex"),
    DATA_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: path.join(work, "storage"),
    BACKUP_DIR: path.join(work, "backups"),
    BACKUP_MONGO: mongoTools ? "on" : "off",
    EMAIL_DRIVER: "memory",
    SMS_DRIVER: "memory",
    PAYMENT_PROVIDER: "mock",
    ACCESS_LOG: "off",
    RATE_LIMIT_MAX: "1000000",
    AUTH_RATE_LIMIT_MAX: "1000000",
    ...(pgBin && { PG_BIN: pgBin }),
    ...(mongoToolsBin && { MONGO_TOOLS_BIN: mongoToolsBin })
  };
  const admin = `${server}/postgres`;
  const storage = drillEnv.STORAGE_LOCAL_DIR;
  const ownUrl = `${server}/drill_own_school`;

  /* 2. Schools, through the product's provisioning */
  let t0 = Date.now();
  const seed = await runChild("node", [
    path.join(ROOT, "scripts/lib/backup/drill-seed.js"),
    "--schools",
    "DRA,DRB",
    "--own",
    `DRC=${ownUrl}`,
    ...(args.demo ? ["--demo", "DRA"] : [])
  ]);
  if (seed.code !== 0) throw new Error("provisioning the drill schools failed");
  timings.seed = Date.now() - t0;
  const urls = Object.fromEntries((await databasesOf(admin)).map(name => [name, `${server}/${name}`]));
  check("provisioned platform + 3 schools", Object.keys(urls).length === 4, Object.keys(urls).join(", "));

  /* 3. Fingerprints */
  const before = {};
  for (const [name, url] of Object.entries(urls)) before[name] = await fingerprint(url);
  const filesBefore = fileFingerprint(storage);
  const mongoBefore = mongoTools ? await mongoFingerprint(drillEnv.MONGO_URI) : {};
  /* The drill is a development environment (src/common/config/environment.js) */
  await sql(`${server}/school_platform`, "COMMENT ON DATABASE school_platform IS 'school_environment=development'");
  const rowsIn = name => Object.values(before[name]).reduce((sum, value) => sum + Number(value.split(":")[0]), 0);
  console.log(
    `Data: ${Object.keys(urls)
      .map(name => `${name} ${rowsIn(name)} rows`)
      .join(", ")}; ${Object.keys(mongoBefore).length} MongoDB collections; ${Object.keys(filesBefore).length} files`
  );
  timings.rows = Object.keys(urls).reduce((sum, name) => sum + rowsIn(name), 0);

  /* 4. Backup and verify */
  t0 = Date.now();
  const backup = await backupRun();
  timings.backup = Date.now() - t0;
  check("backup.sh exits 0", backup.code === 0);
  const stamp = fs.readdirSync(drillEnv.BACKUP_DIR).find(entry => /^\d{8}T\d{6}Z$/.test(entry));
  check("a complete backup folder exists", Boolean(stamp), stamp);
  const backupDir = path.join(drillEnv.BACKUP_DIR, stamp);
  const verify = await sh("backup.sh", ["--verify", backupDir]);
  check("backup.sh --verify passes", verify.code === 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, "MANIFEST.json"), "utf8"));
  check(
    "manifest lists every school with a dump",
    manifest.schools.map(school => school.code).join() === "DRA,DRB,DRC" &&
      manifest.schools.every(school => school.postgres?.sha256)
  );
  const sums = await runChild("shasum", ["-a", "256", "-c", "SHA256SUMS"], { quiet: true, cwd: backupDir });
  check("SHA256SUMS checks with shasum", sums.code === 0 || !(await hasTool("shasum")));

  /* 5. Disaster: every database and file gone, then a full restore on the empty server */
  for (const name of Object.keys(urls)) {
    if (name === "drill_own_school") {
      /* A school's own server: the database is kept, its contents are lost */
      await sql(ownUrl, "DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    } else await sql(admin, `DROP DATABASE "${name}" WITH (FORCE)`);
  }
  fs.rmSync(storage, { recursive: true, force: true });
  check("wiped", (await databasesOf(admin)).join() === "drill_own_school" && !fs.existsSync(storage));

  t0 = Date.now();
  const restore = await sh("restore.sh", [backupDir, "--yes"]);
  timings.restore = Date.now() - t0;
  check("restore.sh (full, empty server) exits 0", restore.code === 0);
  for (const [name, url] of Object.entries(urls)) {
    const changed = diff(before[name], await fingerprint(url));
    check(`${name}: every table identical after restore`, changed.length === 0, changed.slice(0, 5).join(", "));
  }
  const filesChanged = diff(filesBefore, fileFingerprint(storage));
  check("uploaded files identical after restore", filesChanged.length === 0, filesChanged.slice(0, 5).join(", "));
  if (mongoTools) {
    const changed = diff(mongoBefore, await mongoFingerprint(drillEnv.MONGO_URI));
    check("every MongoDB collection identical after restore", changed.length === 0, changed.slice(0, 5).join(", "));
  }
  check(
    "the restored registry carries no environment marker (a dump has none)",
    (await markerOf(admin, "school_platform")) === null
  );

  const migrate = await runChild("node", [path.join(ROOT, "scripts/migrate.js")]);
  check("migrate.js after the restore exits 0", migrate.code === 0);

  /* The restored platform serves: /ready and a sign-in */
  const [ready, login] = await apiCheck({}, "admin@drc.example");
  check("API on the restored databases: /ready 200", ready === 200);
  check("sign-in to a restored school (own database)", login === 200 || login === 201, `${login}`);

  /* 5b. Region move: the same backup onto a second, empty set of servers with --relocate */
  pgData2 = path.join(work, "pgdata2");
  const port2 = await startCluster(pgData2);
  const server2 = `postgres://drill:${password}@127.0.0.1:${port2}`;
  const { MongoMemoryServer: SecondMongo } = await import("mongodb-memory-server");
  mongo2 = await SecondMongo.create();
  const region2 = {
    DATABASE_URL: `${server2}/school_platform`,
    POSTGRES_ADMIN_URL: `${server2}/postgres`,
    MONGO_URI: mongo2.getUri("school_platform"),
    STORAGE_LOCAL_DIR: path.join(work, "storage2")
  };
  const firstServerBefore = {};
  for (const [name, url] of Object.entries(urls)) firstServerBefore[name] = await fingerprint(url);
  t0 = Date.now();
  const moved = await sh("restore.sh", [backupDir, "--relocate", "--yes"], { env: region2 });
  timings.relocate = Date.now() - t0;
  check("restore.sh --relocate onto empty second servers exits 0", moved.code === 0);
  const urls2 = Object.fromEntries(
    (await databasesOf(`${server2}/postgres`)).map(name => [name, `${server2}/${name}`])
  );
  check(
    "second servers hold the registry and all 3 schools",
    ["school_platform", "school_dra", "school_drb", "school_drc"].every(name => urls2[name]),
    Object.keys(urls2).join(", ")
  );
  const pairs = [
    ["school_dra", "school_dra"],
    ["school_drb", "school_drb"],
    ["drill_own_school", "school_drc"]
  ];
  for (const [from, to] of pairs) {
    const changed = urls2[to] ? diff(before[from], await fingerprint(urls2[to])) : ["missing"];
    check(
      `${from} -> second servers' ${to}: every table identical`,
      changed.length === 0,
      changed.slice(0, 5).join(", ")
    );
  }
  if (urls2.school_platform) {
    const platform2 = await fingerprint(urls2.school_platform);
    const changed = diff(before.school_platform, platform2).filter(key => key !== "public.platform_tenants");
    const [own] = await sql(
      urls2.school_platform,
      "SELECT count(*)::int AS n, count(*) FILTER (WHERE database_url IS NOT NULL OR mongo_url IS NOT NULL)::int AS own FROM platform_tenants"
    );
    check(
      "relocated registry: same rows, no school left pointing at its own servers",
      changed.length === 0 && own.n === 3 && own.own === 0,
      `${changed.join(", ")} ${JSON.stringify(own)}`
    );
  }
  const files2 = diff(filesBefore, fileFingerprint(region2.STORAGE_LOCAL_DIR));
  check("relocated files identical", files2.length === 0, files2.slice(0, 5).join(", "));
  if (mongoTools) {
    const changed = diff(mongoBefore, await mongoFingerprint(region2.MONGO_URI));
    check("relocated MongoDB collections identical", changed.length === 0, changed.slice(0, 5).join(", "));
  }
  const migrate2 = await runChild("node", [path.join(ROOT, "scripts/migrate.js")], { env: region2, quiet: true });
  check("migrate.js on the second servers exits 0", migrate2.code === 0);
  const [ready2, login2] = await apiCheck(region2, "admin@drc.example");
  check(
    "API on the second servers: /ready 200 and sign-in to the relocated school",
    ready2 === 200 && (login2 === 200 || login2 === 201),
    `${ready2} / ${login2}`
  );
  let firstTouched = [];
  for (const [name, url] of Object.entries(urls)) {
    firstTouched = firstTouched.concat(
      diff(firstServerBefore[name], await fingerprint(url)).map(key => `${name}:${key}`)
    );
  }
  check(
    "the first servers were not touched by the relocation",
    firstTouched.length === 0,
    firstTouched.slice(0, 5).join(", ")
  );

  /* 6a. One school only: DRA is rolled back, DRB keeps today's change */
  await sql(urls.school_dra, "UPDATE users SET first_name = 'Changed after backup'");
  await sql(urls.school_drb, "UPDATE users SET first_name = 'Changed after backup'");
  const drbChanged = await fingerprint(urls.school_drb);
  const [drbSchool] = await sql(`${server}/school_platform`, "SELECT id FROM platform_tenants WHERE code = 'DRB'");
  fs.writeFileSync(path.join(storage, drbSchool.id, "new-after-backup.txt"), "kept\n");
  const one = await sh("restore.sh", [backupDir, "DRA", "--yes"]);
  check("restore.sh DRA (one school) exits 0", one.code === 0);
  check("DRA identical to the backup", diff(before.school_dra, await fingerprint(urls.school_dra)).length === 0);
  check("DRB untouched by DRA's restore", diff(drbChanged, await fingerprint(urls.school_drb)).length === 0);
  check("DRB's new file untouched", fs.existsSync(path.join(storage, drbSchool.id, "new-after-backup.txt")));

  /* 6b. A school the registry lost comes back with its registry row */
  await sql(`${server}/school_platform`, "DELETE FROM platform_tenants WHERE code = 'DRB'");
  const lost = await sh("restore.sh", [backupDir, "DRB", "--yes"]);
  const [back] = await sql(
    `${server}/school_platform`,
    "SELECT count(*)::int AS n FROM platform_tenants WHERE code = 'DRB'"
  );
  check("a school missing from the registry is restored and re-registered", lost.code === 0 && back.n === 1);
  check("DRB identical to the backup", diff(before.school_drb, await fingerprint(urls.school_drb)).length === 0);
  await runChild("node", [path.join(ROOT, "scripts/rebuild-directory.js")], { quiet: true });

  /* 6c. Failure cases fail loudly and prune nothing */
  const folders = () => fs.readdirSync(drillEnv.BACKUP_DIR).sort().join();
  const snapshot = folders();
  const noRegistry = await backupRun({ env: { DATABASE_URL: `${server}/no_such_database` }, quiet: true });
  check(
    "backup with an unreadable registry exits non-zero",
    noRegistry.code !== 0 && /registry/i.test(noRegistry.output) && folders() === snapshot
  );

  await sql(admin, "ALTER DATABASE school_drb WITH ALLOW_CONNECTIONS false");
  const oneFails = await backupRun({ quiet: true });
  await sql(admin, "ALTER DATABASE school_drb WITH ALLOW_CONNECTIONS true");
  const incomplete = fs.readdirSync(drillEnv.BACKUP_DIR).filter(entry => entry.endsWith(".incomplete"));
  check(
    "a school that cannot be dumped fails the run (.incomplete, nothing pruned)",
    oneFails.code !== 0 && incomplete.length === 1 && fs.existsSync(backupDir)
  );
  const refuseIncomplete = await sh("restore.sh", [path.join(drillEnv.BACKUP_DIR, incomplete[0]), "--yes"], {
    quiet: true
  });
  check("restore refuses an incomplete backup", refuseIncomplete.code !== 0);

  const damaged = path.join(work, "damaged");
  fs.cpSync(backupDir, damaged, { recursive: true });
  const dump = path.join(damaged, "schools", "DRA.postgres.dump");
  const bytes = fs.readFileSync(dump);
  bytes[Math.floor(bytes.length / 2)] ^= 0xff;
  fs.writeFileSync(dump, bytes);
  const draBefore = await fingerprint(urls.school_dra);
  const badRestore = await sh("restore.sh", [damaged, "--yes"], { quiet: true });
  check(
    "restore of a damaged backup fails before touching anything",
    badRestore.code !== 0 &&
      /damaged|checksum/i.test(badRestore.output) &&
      diff(draBefore, await fingerprint(urls.school_dra)).length === 0
  );
  check(
    "--verify reports the damaged file",
    (await sh("backup.sh", ["--verify", damaged], { quiet: true })).code !== 0
  );
  fs.rmSync(dump);
  check(
    "restore with a dump file missing fails",
    (await sh("restore.sh", [damaged, "--yes"], { quiet: true })).code !== 0
  );

  await sql(`${server}/school_platform`, "UPDATE platform_tenants SET code = 'DRX' WHERE code = 'DRC'");
  const fewer = await backupRun({ quiet: true });
  check(
    "a school gone from the registry since the last backup fails the run",
    fewer.code !== 0 && /no longer registered/.test(fewer.output)
  );
  await sql(`${server}/school_platform`, "UPDATE platform_tenants SET code = 'DRC' WHERE code = 'DRX'");

  /* 7. Environment guard (AUD-018): a registry marked production, processes running as development */
  await sql(`${server}/school_platform`, "COMMENT ON DATABASE school_platform IS 'school_environment=production'");
  const guardedApi = await runChild("node", [path.join(ROOT, "src/server.js")], {
    env: { PORT: String(await freePort()) },
    quiet: true,
    timeoutMs: 30_000
  });
  check(
    "the API (development) refuses a registry marked production",
    guardedApi.code !== 0 && /marked school_environment=production/.test(guardedApi.output)
  );
  const guardedMigrate = await runChild("node", [path.join(ROOT, "scripts/migrate.js")], { quiet: true });
  check(
    "migrate.js (development) refuses a registry marked production",
    guardedMigrate.code !== 0 && /Refusing to migrate/.test(guardedMigrate.output)
  );
  const draGuarded = await fingerprint(urls.school_dra);
  const guardedRestore = await sh("restore.sh", [backupDir, "DRA", "--yes"], { quiet: true });
  check(
    "restore.sh (development) refuses a registry marked production and touches nothing",
    guardedRestore.code !== 0 &&
      /Refusing to restore/.test(guardedRestore.output) &&
      diff(draGuarded, await fingerprint(urls.school_dra)).length === 0
  );
  await sql(`${server}/school_platform`, "COMMENT ON DATABASE school_platform IS 'school_environment=development'");
  const inPlace = await sh("restore.sh", [backupDir, "--yes"], { quiet: true });
  check(
    "an in-place full restore keeps the registry's environment marker",
    inPlace.code === 0 && (await markerOf(admin, "school_platform")) === "school_environment=development"
  );

  const summary = mongoTools
    ? "MongoDB included (mongodump/mongorestore found)"
    : "MongoDB NOT exercised: mongodump/mongorestore are not installed (backup ran with BACKUP_MONGO=off)";
  console.log(
    `\nTimings: seed ${(timings.seed / 1000).toFixed(1)} s, backup ${(timings.backup / 1000).toFixed(1)} s, ` +
      `full restore ${(timings.restore / 1000).toFixed(1)} s, relocation onto new servers ${(timings.relocate / 1000).toFixed(1)} s ` +
      `(${timings.rows} rows). ${summary}.`
  );
  timings.mongo = mongoTools;
  timings.postgres = version.server_version;
};

try {
  await main();
} catch (error) {
  check("drill ran to the end", false, error.stack);
} finally {
  await cleanup();
}
const failed = checks.filter(entry => !entry.ok);
if (args.report) {
  fs.writeFileSync(
    args.report,
    JSON.stringify(
      { at: new Date().toISOString(), passed: checks.length - failed.length, checks: checks.length, timings },
      null,
      2
    )
  );
}
console.log(
  `\n${failed.length ? "DRILL FAILED" : "DRILL PASSED"}: ${checks.length - failed.length} of ${checks.length} checks`
);
process.exit(failed.length ? 1 : 0);
