/* Shared helpers for scripts/backup.js, scripts/restore.js and scripts/backup-drill.js.
   Tools are run without a shell (arguments are never interpreted) and connection
   passwords are handed over through the environment or a private file, never on the
   command line where `ps` would show them. */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";

export const MANIFEST = "MANIFEST.json";
export const SUMS = "SHA256SUMS";
export const FORMAT = "school-backup/1";
/* Backup folders are named by their UTC start time: 20261130T203000Z */
export const STAMP = /^\d{8}T\d{6}Z$/;

export const stampOf = date =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
export const dateOfStamp = stamp =>
  new Date(
    `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`
  );

export const fail = message => {
  const error = new Error(message);
  error.expected = true;
  return error;
};

/* PG_BIN / MONGO_TOOLS_BIN point at the directory of a specific client version */
export const tool = name => {
  const dir = name.startsWith("mongo")
    ? process.env.MONGO_TOOLS_BIN
    : name.startsWith("pg_") || name === "psql"
      ? process.env.PG_BIN
      : "";
  return dir ? path.join(dir, name) : name;
};

/* Run a program and wait for it; rejects with the end of its stderr on failure */
export const run = (command, args, { env = {}, cwd } = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, cwd, stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    let err = "";
    child.stdout.on("data", chunk => out.push(chunk));
    child.stderr.on("data", chunk => {
      err = (err + chunk).slice(-20_000);
    });
    child.on("error", error =>
      reject(error.code === "ENOENT" ? fail(`${command} is not installed (or not on PATH)`) : error)
    );
    child.on("close", (code, signal) => {
      if (code === 0) return resolve({ stdout: Buffer.concat(out).toString("utf8"), stderr: err });
      const tail = err.trim().split("\n").slice(-6).join(" | ");
      reject(fail(`${path.basename(command)} failed (${signal ?? `exit ${code}`}): ${tail || "no error output"}`));
    });
  });

export const toolVersion = async name => {
  const { stdout } = await run(tool(name), ["--version"]);
  return stdout.split("\n")[0].trim();
};
export const majorOf = versionText => Number(/(\d+)(?:\.\d+)?/.exec(versionText)?.[1] ?? NaN);

export const sha256File = file =>
  new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", chunk => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });

export const describeFile = async (dir, relative) => {
  const full = path.join(dir, relative);
  return { file: relative, bytes: fs.statSync(full).size, sha256: await sha256File(full) };
};

/* ---- PostgreSQL ---- */

/* A libpq connection string without the password, plus the environment that carries it */
export const pgTarget = url => {
  const parsed = new URL(url);
  const password = parsed.password ? decodeURIComponent(parsed.password) : "";
  parsed.password = "";
  return {
    connection: parsed.toString(),
    env: { ...(password && { PGPASSWORD: password }), PGAPPNAME: "school-backup", PGCONNECT_TIMEOUT: "15" },
    database: decodeURIComponent(parsed.pathname.slice(1)),
    /* For messages: never the credentials */
    where: `${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}/${decodeURIComponent(parsed.pathname.slice(1))}`
  };
};

export const withPg = async (url, fn) => {
  const client = new pg.Client({ connectionString: url, application_name: "school-backup" });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
};

/* migrate.js and restore.js write to the database at url: refuse one whose environment marker
   differs from APP_ENV (src/common/config/environment.js). An unmarked or missing database
   is accepted (an empty server). Returns the marker. */
export const assertWritableEnvironment = async (url, appEnv, action) => {
  const { assertDatabaseEnvironment } = await import("../../../src/common/config/environment.js");
  try {
    return await withPg(url, client =>
      assertDatabaseEnvironment(async text => (await client.query(text)).rows, appEnv, {
        requireMarker: false,
        action
      })
    );
  } catch (error) {
    if (error.code === "3D000") return null; /* no such database yet */
    throw error;
  }
};

const quote = name => `"${String(name).replace(/"/g, '""')}"`;
export const quoteIdent = quote;

/* Exact row counts of every table (in the caller's snapshot), and the schema version */
export const pgInventory = async client => {
  const { rows: tables } = await client.query(
    `SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      ORDER BY 1, 2`
  );
  const counts = {};
  for (const table of tables) {
    const { rows } = await client.query(
      `SELECT count(*)::bigint AS n FROM ${quote(table.schema)}.${quote(table.name)}`
    );
    counts[`${table.schema}.${table.name}`] = Number(rows[0].n);
  }
  const { rows: version } = await client.query("SELECT current_setting('server_version_num')::int AS v");
  let migrations = null;
  const { rows: hasTable } = await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ok");
  if (hasTable[0].ok) {
    const { rows } = await client.query(
      "SELECT count(*)::int AS count, max(created_at)::bigint AS last FROM drizzle.__drizzle_migrations"
    );
    migrations = { count: rows[0].count, last: rows[0].last === null ? null : Number(rows[0].last) };
  }
  return { counts, serverVersionNum: version[0].v, migrations };
};

export const compareCounts = (expected, actual) => {
  const problems = [];
  for (const [table, count] of Object.entries(expected ?? {})) {
    if (!(table in actual)) problems.push(`${table} missing`);
    else if (actual[table] !== count) problems.push(`${table} ${actual[table]} rows, expected ${count}`);
  }
  for (const table of Object.keys(actual))
    if (!(table in (expected ?? {}))) problems.push(`${table} not in the backup`);
  return problems;
};

/* ---- MongoDB ---- */

/* mongodump/mongorestore and the counting connection need the server URI without a database
   (the tools take the database separately) but with the same authentication database the
   application uses: the URI's database when it names no authSource. */
const MONGO_URI = /^(mongodb(?:\+srv)?:\/\/)([^/?]*)(?:\/([^?]*))?(?:\?(.*))?$/;
export const mongoTarget = (uri, database) => {
  const match = MONGO_URI.exec(uri);
  if (!match) throw fail("MongoDB connection string not understood (expected mongodb:// or mongodb+srv://)");
  const [, scheme, authority, pathDb = "", query = ""] = match;
  const params = new URLSearchParams(query);
  const hasCredentials = authority.includes("@");
  if (hasCredentials && !params.has("authSource")) params.set("authSource", decodeURIComponent(pathDb) || "admin");
  const queryText = params.toString();
  return {
    uri: `${scheme}${authority}/${queryText ? `?${queryText}` : ""}`,
    database: database ?? decodeURIComponent(pathDb),
    where: `${authority.replace(/^.*@/, "")}/${database ?? decodeURIComponent(pathDb)}`
  };
};

/* mongodump/mongorestore read the URI (with its password) from a private file */
export const withMongoConfig = async (uri, fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "school-mongo-"));
  const file = path.join(dir, "config.yaml");
  fs.writeFileSync(file, `uri: "${uri.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"\n`, { mode: 0o600 });
  try {
    return await fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

export const withMongo = async (uri, fn) => {
  const { default: mongoose } = await import("mongoose");
  const connection = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 15_000 }).asPromise();
  try {
    return await fn(connection);
  } finally {
    await connection.close().catch(() => {});
  }
};

export const mongoCounts = async (connection, database) => {
  const db = connection.useDb(database, { useCache: false }).db;
  const collections = await db.listCollections({ type: "collection" }, { nameOnly: true }).toArray();
  const counts = {};
  for (const { name } of collections.sort((a, b) => a.name.localeCompare(b.name))) {
    if (name.startsWith("system.")) continue;
    counts[name] = await db.collection(name).countDocuments({});
  }
  return counts;
};

/* ---- Files ---- */

/* Regular files in a tar.gz (directories end with "/") */
export const tarFileCount = async archive => {
  const { stdout } = await run("tar", ["-tzf", archive], { env: { COPYFILE_DISABLE: "1" } });
  return stdout.split("\n").filter(line => line && !line.endsWith("/")).length;
};

export const countFiles = dir => {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) if (entry.isFile()) count += 1;
  return count;
};

/* ---- Output ---- */

export const humanBytes = bytes =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
      ? `${(bytes / 1024).toFixed(1)} kB`
      : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
export const seconds = ms => `${(ms / 1000).toFixed(1)} s`;
