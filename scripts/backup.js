/* Backup of the whole platform: the registry, every school's PostgreSQL and MongoDB
   databases and (STORAGE_DRIVER=local) every school's uploaded files, with a manifest,
   checksums and row counts that a restore verifies against.

     npm run backup                        # or: node scripts/backup.js
     node scripts/backup.js --verify backups/20261130T203000Z     # check a backup offline

   Layout of $BACKUP_DIR/<UTC start time>/:
     MANIFEST.json                 what is in it: schools, files, sizes, SHA-256, row counts
     SHA256SUMS                    `shasum -a 256 -c SHA256SUMS` works too
     platform.postgres.dump        pg_dump custom format (the registry)
     platform.mongo.archive.gz     mongodump archive
     schools/<CODE>.postgres.dump, schools/<CODE>.mongo.archive.gz, schools/<CODE>.files.tar.gz
     files/_other.tar.gz           files under STORAGE_LOCAL_DIR that belong to no school

   A run that fails anywhere (registry unreadable, a dump failing, a tool missing) exits
   non-zero, leaves <stamp>.incomplete (or .partial if it stopped) and deletes nothing.
   Old backups are pruned only after a complete one. Each PostgreSQL dump and its row
   counts come from one snapshot, so the restore can compare them exactly.

   Settings (environment or .env): DATABASE_URL, POSTGRES_ADMIN_URL (direct, unpooled, the
   role that owns the databases), MONGO_URI, DATA_ENCRYPTION_KEY or JWT_SECRET (schools
   with their own servers), STORAGE_DRIVER/STORAGE_LOCAL_DIR, and:
     BACKUP_DIR=./backups              BACKUP_KEEP_DAYS=14     BACKUP_KEEP_MIN=7 (newest kept regardless)
     BACKUP_MONGO=on|off               off only where MongoDB is backed up another way
     BACKUP_UPLOAD_COMMAND             off-site copy, run with $BACKUP_PATH and $BACKUP_NAME set,
                                       e.g. rclone copy "$BACKUP_PATH" offsite-crypt:school/"$BACKUP_NAME"
     BACKUP_S3_URI                     shortcut: aws s3 cp --recursive to <uri>/<name>
     BACKUP_HEARTBEAT_URL              requested after a complete backup (dead man's switch)
     BACKUP_FAILURE_URL                requested after a failed run
     BACKUP_METRICS_FILE               Prometheus textfile (node_exporter) with the last success time
     BACKUP_ALLOW_FEWER_SCHOOLS=yes    a school was deleted on purpose since the last backup
     PG_BIN, MONGO_TOOLS_BIN           directories of the client tools (default: PATH)
   pg_dump must be at least the server's major version. See docs/OPERATIONS.md. */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  FORMAT,
  MANIFEST,
  STAMP,
  SUMS,
  dateOfStamp,
  describeFile,
  fail,
  humanBytes,
  majorOf,
  mongoCounts,
  pgInventory,
  pgTarget,
  run,
  seconds,
  sha256File,
  stampOf,
  tarFileCount,
  tool,
  toolVersion,
  withMongo,
  withMongoConfig,
  withPg
} from "./lib/backup/common.js";

const { values: args } = parseArgs({
  options: {
    verify: { type: "string" },
    "skip-mongo": { type: "boolean", default: false },
    help: { type: "boolean", default: false }
  }
});
if (args.help) {
  console.log("Usage: node scripts/backup.js [--skip-mongo] | --verify <backup directory>");
  process.exit(0);
}

/* ---------------------------------------------------------------- verify */

/* Offline check of a backup folder: checksums, every manifest entry present, every dump
   readable by pg_restore, every archive complete. Exit 1 on any problem. */
const verifyBackup = async dir => {
  const problems = [];
  const manifestPath = path.join(dir, MANIFEST);
  if (!fs.existsSync(manifestPath)) throw fail(`${dir} has no ${MANIFEST}: not a backup made by scripts/backup.js`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.format !== FORMAT) problems.push(`unknown manifest format ${manifest.format}`);
  if (!manifest.complete) problems.push(`the backup is incomplete: ${(manifest.failures ?? []).join("; ")}`);

  const sums = fs.existsSync(path.join(dir, SUMS)) ? fs.readFileSync(path.join(dir, SUMS), "utf8") : "";
  const listed = new Map(
    sums
      .split("\n")
      .filter(Boolean)
      .map(line => [line.slice(66), line.slice(0, 64)])
  );
  if (!listed.size) problems.push(`${SUMS} is missing or empty`);

  const parts = [
    ["platform postgres", manifest.platform?.postgres],
    ["platform mongo", manifest.platform?.mongo],
    ...(manifest.schools ?? []).flatMap(school => [
      [`${school.code} postgres`, school.postgres],
      [`${school.code} mongo`, school.mongo],
      [`${school.code} files`, school.files]
    ]),
    ["other files", manifest.otherFiles]
  ].filter(([, part]) => part?.file);
  for (const school of manifest.schools ?? [])
    if (!school.postgres?.file) problems.push(`${school.code}: no PostgreSQL dump`);

  for (const [label, part] of parts) {
    const full = path.join(dir, part.file);
    if (!fs.existsSync(full)) {
      problems.push(`${label}: ${part.file} is missing`);
      continue;
    }
    const sum = await sha256File(full);
    if (sum !== part.sha256 || listed.get(part.file) !== sum) problems.push(`${label}: ${part.file} checksum mismatch`);
    try {
      if (part.file.endsWith(".postgres.dump")) await run(tool("pg_restore"), ["--list", full]);
      else if (part.file.endsWith(".tar.gz")) {
        const count = await tarFileCount(full);
        if (count !== part.fileCount)
          problems.push(`${label}: ${count} files in the archive, manifest says ${part.fileCount}`);
      } else if (part.file.endsWith(".gz")) await run("gzip", ["-t", full]);
    } catch (error) {
      problems.push(`${label}: ${part.file} unreadable (${error.message})`);
    }
  }
  return { manifest, problems, checked: parts.length };
};

if (args.verify) {
  try {
    const { manifest, problems, checked } = await verifyBackup(args.verify);
    if (problems.length) {
      console.error(`Backup ${args.verify} FAILED verification:\n  ${problems.join("\n  ")}`);
      process.exit(1);
    }
    console.log(
      `Backup ${manifest.name} verified: ${checked} file(s), ${manifest.schools.length} school(s), checksums and archives OK`
    );
    process.exit(0);
  } catch (error) {
    console.error(`Verification failed: ${error.message}`);
    process.exit(1);
  }
}

/* ---------------------------------------------------------------- backup */

const { default: env } = await import("../src/common/config/env.config.js");
const { loadInventory } = await import("./lib/backup/inventory.js");

const settings = {
  dir: path.resolve(process.env.BACKUP_DIR || "./backups"),
  keepDays: Number(process.env.BACKUP_KEEP_DAYS ?? 14),
  keepMin: Number(process.env.BACKUP_KEEP_MIN ?? 7),
  mongo: !args["skip-mongo"] && (process.env.BACKUP_MONGO ?? "on") !== "off",
  files: env.storage.driver === "local" ? path.resolve(env.storage.localDir) : null,
  allowFewer: process.env.BACKUP_ALLOW_FEWER_SCHOOLS === "yes"
};

const started = new Date();
const name = stampOf(started);
const failures = [];
const warnings = [];
let workDir = null;
let finalDir = null;

const lockDir = path.join(settings.dir, ".backup.lock");
const takeLock = () => {
  fs.mkdirSync(settings.dir, { recursive: true, mode: 0o700 });
  try {
    fs.mkdirSync(lockDir);
  } catch {
    let pid = 0;
    let alive = false;
    try {
      pid = Number(fs.readFileSync(path.join(lockDir, "pid"), "utf8").trim());
      alive = pid > 0 && process.kill(pid, 0);
    } catch {
      alive = false;
    }
    if (alive) throw fail(`another backup (pid ${pid}) is running in ${settings.dir}`);
    fs.rmSync(lockDir, { recursive: true, force: true });
    fs.mkdirSync(lockDir);
  }
  fs.writeFileSync(path.join(lockDir, "pid"), String(process.pid));
};
const releaseLock = () => fs.rmSync(lockDir, { recursive: true, force: true });

/* pg_dump inside an exported snapshot: the row counts in the manifest are exactly what
   the dump holds */
const dumpPostgres = async (url, relativeFile) => {
  const target = pgTarget(url);
  return withPg(url, async client => {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const { rows } = await client.query("SELECT pg_export_snapshot() AS snapshot");
    const inventory = await pgInventory(client);
    const file = path.join(workDir, relativeFile);
    await run(
      tool("pg_dump"),
      [
        "--format=custom",
        "--no-owner",
        "--no-privileges",
        `--snapshot=${rows[0].snapshot}`,
        `--file=${file}`,
        `--dbname=${target.connection}`
      ],
      { env: target.env }
    );
    await client.query("COMMIT");
    /* A truncated or unreadable dump fails here, not at restore time */
    await run(tool("pg_restore"), ["--list", file]);
    return {
      ...(await describeFile(workDir, relativeFile)),
      database: target.database,
      serverVersionNum: inventory.serverVersionNum,
      migrations: inventory.migrations,
      tables: inventory.counts
    };
  });
};

/* mongodump of one database; counts before and after (MongoDB has no shared snapshot with
   the dump, so the restore only demands exact counts when nothing changed meanwhile) */
const dumpMongo = async (target, relativeFile) =>
  withMongo(target.uri, async connection => {
    const before = await mongoCounts(connection, target.database);
    const file = path.join(workDir, relativeFile);
    await withMongoConfig(target.uri, config =>
      run(tool("mongodump"), [
        `--config=${config}`,
        `--db=${target.database}`,
        `--archive=${file}`,
        "--gzip",
        "--quiet"
      ])
    );
    const after = await mongoCounts(connection, target.database);
    const exact = JSON.stringify(before) === JSON.stringify(after);
    if (!exact) warnings.push(`${target.database}: MongoDB documents changed during the dump (counts are a range)`);
    return {
      ...(await describeFile(workDir, relativeFile)),
      database: target.database,
      collections: after,
      ...(!exact && { collectionsBefore: before }),
      exact
    };
  });

const archiveFiles = async (folders, relativeFile) => {
  const present = folders.filter(folder => fs.existsSync(path.join(settings.files, folder)));
  if (!present.length) return { file: null, fileCount: 0, folders: [] };
  const file = path.join(workDir, relativeFile);
  await run("tar", ["-czf", file, "-C", settings.files, ...present], { env: { COPYFILE_DISABLE: "1" } });
  return { ...(await describeFile(workDir, relativeFile)), fileCount: await tarFileCount(file), folders: present };
};

/* One part of the backup; a failure is recorded and the run carries on with the rest */
const attempt = async (label, fn) => {
  const t0 = Date.now();
  try {
    const result = await fn();
    console.log(
      `  ${label}: ok${result?.bytes ? ` (${humanBytes(result.bytes)})` : ""} in ${seconds(Date.now() - t0)}`
    );
    return result;
  } catch (error) {
    console.error(`  ${label}: FAILED ${error.message}`);
    failures.push(`${label}: ${error.message}`);
    return { error: error.message };
  }
};

const completeBackups = () =>
  fs
    .readdirSync(settings.dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && STAMP.test(entry.name))
    .map(entry => entry.name)
    .filter(stamp => {
      try {
        return JSON.parse(fs.readFileSync(path.join(settings.dir, stamp, MANIFEST), "utf8")).complete === true;
      } catch {
        return false;
      }
    })
    .sort();

const prune = () => {
  const complete = completeBackups();
  const cutoff = Date.now() - settings.keepDays * 86_400_000;
  const keep = new Set(complete.slice(-Math.max(settings.keepMin, 1)));
  const removed = [];
  for (const stamp of complete) {
    if (keep.has(stamp) || dateOfStamp(stamp).getTime() >= cutoff) continue;
    fs.rmSync(path.join(settings.dir, stamp), { recursive: true, force: true });
    removed.push(stamp);
  }
  /* Failed runs are kept for inspection for as long as good ones */
  for (const entry of fs.readdirSync(settings.dir)) {
    const match = /^(\d{8}T\d{6}Z)\.(partial|incomplete)$/.exec(entry);
    if (match && dateOfStamp(match[1]).getTime() < cutoff) {
      fs.rmSync(path.join(settings.dir, entry), { recursive: true, force: true });
      removed.push(entry);
    }
  }
  return removed;
};

const ping = async url => {
  if (!url) return;
  try {
    await fetch(url, { signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    console.error(`Heartbeat ${new URL(url).host} not reached: ${error.message}`);
  }
};

const writeMetrics = manifest => {
  const file = process.env.BACKUP_METRICS_FILE;
  if (!file) return;
  const lines = [
    "# HELP school_backup_last_success_timestamp_seconds End of the last complete backup.",
    "# TYPE school_backup_last_success_timestamp_seconds gauge",
    `school_backup_last_success_timestamp_seconds ${Math.round(Date.parse(manifest.finishedAt) / 1000)}`,
    "# TYPE school_backup_last_duration_seconds gauge",
    `school_backup_last_duration_seconds ${Math.round(manifest.durationMs / 1000)}`,
    "# TYPE school_backup_last_size_bytes gauge",
    `school_backup_last_size_bytes ${manifest.totalBytes}`,
    "# TYPE school_backup_last_schools gauge",
    `school_backup_last_schools ${manifest.schools.length}`
  ];
  fs.writeFileSync(`${file}.tmp`, `${lines.join("\n")}\n`);
  fs.renameSync(`${file}.tmp`, file);
};

const main = async () => {
  if (!(settings.keepDays >= 1) || !(settings.keepMin >= 1))
    throw fail("BACKUP_KEEP_DAYS and BACKUP_KEEP_MIN must be 1 or more");
  takeLock();
  try {
    /* Tools first: a missing or too old pg_dump must not be found out school by school */
    const versions = { pg_dump: await toolVersion("pg_dump"), pg_restore: await toolVersion("pg_restore") };
    if (settings.mongo) versions.mongodump = await toolVersion("mongodump");

    const inventory = await loadInventory();
    const serverVersion = await withPg(inventory.platform.postgresUrl, async client =>
      Number((await client.query("SELECT current_setting('server_version_num') AS v")).rows[0].v)
    );
    if (majorOf(versions.pg_dump.replace(/^\D+/, "")) < Math.floor(serverVersion / 10_000)) {
      throw fail(
        `${versions.pg_dump} cannot dump a PostgreSQL ${Math.floor(serverVersion / 10_000)} server: install the matching client (or set PG_BIN)`
      );
    }

    /* A school that was in the last complete backup and is gone from the registry */
    const previous = completeBackups().at(-1);
    const missing = previous
      ? JSON.parse(fs.readFileSync(path.join(settings.dir, previous, MANIFEST), "utf8"))
          .schools.map(school => school.code)
          .filter(code => !inventory.schools.some(school => school.code === code))
      : [];

    const taken = fs.readdirSync(settings.dir).filter(entry => entry.startsWith(name));
    if (taken.length) throw fail(`a backup named ${name} already exists in ${settings.dir}`);
    workDir = path.join(settings.dir, `${name}.partial`);
    fs.mkdirSync(path.join(workDir, "schools"), { recursive: true, mode: 0o700 });
    console.log(
      `Backing up the platform and ${inventory.schools.length} school(s) to ${workDir}` +
        `${settings.mongo ? "" : " (MongoDB SKIPPED)"}${settings.files ? "" : " (files: STORAGE_DRIVER is not local)"}`
    );

    if (!settings.files)
      warnings.push(
        `uploaded files are not in this backup (STORAGE_DRIVER=${env.storage.driver}): rely on bucket versioning`
      );
    if (!settings.mongo) warnings.push("MongoDB was not backed up (BACKUP_MONGO=off or --skip-mongo)");

    const manifest = {
      format: FORMAT,
      name,
      startedAt: started.toISOString(),
      appVersion: env.appVersion,
      tools: versions,
      options: { mongo: settings.mongo, files: settings.files ? "local" : env.storage.driver },
      platform: {
        database: inventory.platform.database,
        mongoDatabase: inventory.platform.mongo.database,
        postgres: await attempt("platform postgres", () =>
          dumpPostgres(inventory.platform.postgresUrl, "platform.postgres.dump")
        ),
        mongo: settings.mongo
          ? await attempt("platform mongo", () => dumpMongo(inventory.platform.mongo, "platform.mongo.archive.gz"))
          : null
      },
      schools: []
    };

    for (const school of inventory.schools) {
      const { record } = school;
      manifest.schools.push({
        code: school.code,
        id: record.id,
        name: record.name,
        status: record.status,
        databaseName: record.databaseName,
        mongoDatabaseName: record.mongoDatabaseName,
        ownDatabase: Boolean(record.databaseUrl),
        ownMongo: Boolean(record.mongoUrl),
        /* The registry row as it was (connection strings stay encrypted), so one school can
           be restored onto a platform that no longer lists it */
        registry: record,
        postgres: await attempt(`${school.code} postgres`, () =>
          dumpPostgres(school.postgresUrl, `schools/${school.code}.postgres.dump`)
        ),
        mongo: settings.mongo
          ? await attempt(`${school.code} mongo`, () =>
              dumpMongo(school.mongo, `schools/${school.code}.mongo.archive.gz`)
            )
          : null,
        files: settings.files
          ? await attempt(`${school.code} files`, () =>
              archiveFiles([record.id], `schools/${school.code}.files.tar.gz`)
            )
          : null
      });
    }

    if (settings.files && fs.existsSync(settings.files)) {
      const known = new Set(inventory.schools.map(school => school.record.id));
      const other = fs.readdirSync(settings.files).filter(entry => !entry.startsWith(".") && !known.has(entry));
      fs.mkdirSync(path.join(workDir, "files"), { mode: 0o700 });
      manifest.otherFiles = other.length
        ? await attempt("other files", () => archiveFiles(other, "files/_other.tar.gz"))
        : null;
    }

    const parts = [
      manifest.platform.postgres,
      manifest.platform.mongo,
      manifest.otherFiles,
      ...manifest.schools.flatMap(school => [school.postgres, school.mongo, school.files])
    ].filter(part => part?.file);
    fs.writeFileSync(
      path.join(workDir, SUMS),
      parts.map(part => `${part.sha256}  ${part.file}`).join("\n") + (parts.length ? "\n" : "")
    );
    manifest.finishedAt = new Date().toISOString();
    manifest.durationMs = Date.now() - started.getTime();
    manifest.totalBytes = parts.reduce((sum, part) => sum + part.bytes, 0);
    manifest.warnings = warnings;
    manifest.failures = failures;
    manifest.complete = failures.length === 0;
    fs.writeFileSync(path.join(workDir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

    finalDir = path.join(settings.dir, manifest.complete ? name : `${name}.incomplete`);
    fs.renameSync(workDir, finalDir);
    workDir = null;

    if (!manifest.complete) {
      throw fail(`${failures.length} part(s) failed; kept as ${finalDir} and nothing was pruned`);
    }

    /* Self-check before anything old is deleted */
    const check = await verifyBackup(finalDir);
    if (check.problems.length) throw fail(`the new backup does not verify: ${check.problems.join("; ")}`);
    const expectedParts = 1 + manifest.schools.length;
    const dumps = parts.filter(part => part.file.endsWith(".postgres.dump")).length;
    if (dumps !== expectedParts) throw fail(`expected ${expectedParts} PostgreSQL dumps, found ${dumps}`);

    const upload = process.env.BACKUP_UPLOAD_COMMAND;
    if (upload || process.env.BACKUP_S3_URI) {
      console.log("Copying off-site…");
      const uploadEnv = { BACKUP_PATH: finalDir, BACKUP_NAME: name };
      if (upload) await run("sh", ["-c", upload], { env: uploadEnv });
      else
        await run("aws", [
          "s3",
          "cp",
          "--recursive",
          "--only-show-errors",
          finalDir,
          `${process.env.BACKUP_S3_URI.replace(/\/$/, "")}/${name}`
        ]);
    }

    if (missing.length && !settings.allowFewer) {
      throw fail(
        `school(s) ${missing.join(", ")} were in backup ${previous} but are no longer registered. ` +
          "Nothing was pruned. If they were deleted on purpose, run once with BACKUP_ALLOW_FEWER_SCHOOLS=yes"
      );
    }

    const removed = prune();
    fs.writeFileSync(
      path.join(settings.dir, "last-success.json"),
      `${JSON.stringify({ name, finishedAt: manifest.finishedAt, schools: manifest.schools.length, totalBytes: manifest.totalBytes }, null, 2)}\n`
    );
    writeMetrics(manifest);
    await ping(process.env.BACKUP_HEARTBEAT_URL);
    for (const warning of warnings) console.log(`Warning: ${warning}`);
    console.log(
      `Backup complete: ${finalDir} (${manifest.schools.length} school(s), ${humanBytes(manifest.totalBytes)}, ${seconds(manifest.durationMs)})` +
        `${removed.length ? `; pruned ${removed.join(", ")}` : ""}`
    );
  } finally {
    releaseLock();
  }
};

try {
  await main();
} catch (error) {
  if (workDir && fs.existsSync(workDir)) console.error(`Partial backup left in ${workDir}`);
  console.error(`BACKUP FAILED: ${error.expected ? error.message : error.stack}`);
  await ping(process.env.BACKUP_FAILURE_URL);
  process.exit(1);
}
process.exit(0);
