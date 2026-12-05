/* Restore a backup made by scripts/backup.js. DESTRUCTIVE for what it restores: each
   restored database is dropped and recreated from the dump. Stop the API and workers first.

     npm run restore -- backups/20261130T203000Z            # everything: registry, then every school
     npm run restore -- backups/20261130T203000Z GVS SVS    # only these schools; others untouched
     options: --skip-mongo --skip-files --allow-incomplete --yes (or RESTORE_CONFIRM=yes)
              --relocate: every school onto THIS environment's servers (POSTGRES_ADMIN_URL,
              MONGO_URI), never onto a school's own servers, whose strings are removed from
              the restored registry: restore drills, region moves (docs/HOSTING.md)

   Works on empty servers: the schools come from the backup's MANIFEST, not from the live
   registry, and missing databases are created. A school no longer in the registry gets its
   registry row back from the manifest. Every restored database is checked against the row
   counts recorded at backup time, and every school's files against the archive; the run
   exits non-zero if anything did not restore exactly.

   Afterwards (also printed): npm run db:migrate, npm run mongo:sync-indexes,
   npm run directory:rebuild. Settings as for scripts/backup.js (POSTGRES_ADMIN_URL must be
   allowed to create and drop the databases). Refuses a platform database whose environment
   marker differs from APP_ENV (scripts/db-environment.js); an unmarked one is accepted. */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  FORMAT,
  MANIFEST,
  SUMS,
  compareCounts,
  countFiles,
  fail,
  mongoCounts,
  pgInventory,
  pgTarget,
  assertWritableEnvironment,
  quoteIdent,
  run,
  seconds,
  sha256File,
  tool,
  toolVersion,
  withMongo,
  withMongoConfig,
  withPg
} from "./lib/backup/common.js";

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "skip-mongo": { type: "boolean", default: false },
    "skip-files": { type: "boolean", default: false },
    "allow-incomplete": { type: "boolean", default: false },
    relocate: { type: "boolean", default: false },
    yes: { type: "boolean", default: false }
  }
});
const [sourceArg, ...codes] = positionals;
if (!sourceArg) {
  console.error(
    "Usage: node scripts/restore.js <backup directory> [SCHOOL_CODE ...] [--skip-mongo] [--skip-files] [--relocate]"
  );
  process.exit(1);
}
const source = path.resolve(sourceArg);

const { default: env } = await import("../src/common/config/env.config.js");
const { maintenanceUrl, platformAdminUrl, schoolAdminUrl } = await import("../src/common/tenancy/adminUrls.js");
const { schoolMongo } = await import("./lib/backup/inventory.js");
const { grantRuntimeRole } = await import("../src/common/tenancy/roles.js");
const { drizzle } = await import("drizzle-orm/node-postgres");
const { eq } = await import("drizzle-orm");
const { platformTenants } = await import("../src/common/tenancy/registry.schema.js");

const results = [];
const record = (label, ok, detail) => {
  results.push({ label, ok, detail });
  console.log(`  ${label}: ${ok ? "OK" : "FAILED"}${detail ? ` ${detail}` : ""}`);
};

/* ---- checks before anything is touched ---- */

const loadManifest = async () => {
  const file = path.join(source, MANIFEST);
  if (!fs.existsSync(file)) throw fail(`${source} has no ${MANIFEST}: not a backup made by scripts/backup.js`);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  if (manifest.format !== FORMAT) throw fail(`unknown backup format ${manifest.format}`);
  if (!manifest.complete && !args["allow-incomplete"]) {
    throw fail(
      `this backup is incomplete (${(manifest.failures ?? []).join("; ")}); pass --allow-incomplete to use it anyway`
    );
  }
  return manifest;
};

const checkFile = async part => {
  const full = path.join(source, part.file);
  if (!fs.existsSync(full)) throw fail(`${part.file} is missing from the backup`);
  if ((await sha256File(full)) !== part.sha256) throw fail(`${part.file} is damaged (checksum mismatch)`);
  return full;
};

/* ---- PostgreSQL ---- */

const NAME = /^[A-Za-z0-9_-]{1,63}$/;

/* Drop and create the database (the dump then lands in an empty one). Without the right to
   drop it (a school's own server), empty its schemas instead. */
/* A connection to the server through another database than the one being dropped: the
   admin URL's own database, or "postgres" when that is the one (or does not exist yet) */
const serverConnection = async avoid => {
  const admin = env.tenancy.postgresAdminUrl;
  if (pgTarget(admin).database !== avoid) {
    try {
      await withPg(admin, async () => {});
      return admin;
    } catch {
      /* e.g. the admin URL names the platform database, which an empty server lacks */
    }
  }
  return maintenanceUrl();
};

const recreateDatabase = async (url, { shared }) => {
  const { database } = pgTarget(url);
  if (!NAME.test(database)) throw fail(`refusing unusual database name ${database}`);
  if (shared) {
    await withPg(await serverConnection(database), async client => {
      await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(database)} WITH (FORCE)`);
      await client.query(`CREATE DATABASE ${quoteIdent(database)}`);
    });
    return "recreated";
  }
  await withPg(url, async client => {
    await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
  });
  return "emptied";
};

const restorePostgres = async (part, url, { shared }) => {
  const file = await checkFile(part);
  const how = await recreateDatabase(url, { shared });
  const target = pgTarget(url);
  await run(
    tool("pg_restore"),
    ["--no-owner", "--no-privileges", "--exit-on-error", "--single-transaction", `--dbname=${target.connection}`, file],
    { env: target.env }
  );
  const actual = await withPg(url, pgInventory);
  const problems = compareCounts(part.tables, actual.counts);
  if (problems.length) throw fail(`row counts differ: ${problems.slice(0, 5).join("; ")}`);
  /* Dumps carry no privileges: give the API's own role its row rights back */
  if (env.migrations.appRole) await withPg(url, client => grantRuntimeRole(client, env.migrations.appRole));
  const rows = Object.values(actual.counts).reduce((sum, n) => sum + n, 0);
  return `${how} ${target.where}, ${Object.keys(actual.counts).length} tables / ${rows} rows match the backup`;
};

/* ---- MongoDB ---- */

const restoreMongo = async (part, target) => {
  const file = await checkFile(part);
  await withMongo(target.uri, async connection => {
    await connection.useDb(target.database, { useCache: false }).db.dropDatabase();
    const remap =
      part.database === target.database ? [] : [`--nsFrom=${part.database}.*`, `--nsTo=${target.database}.*`];
    await withMongoConfig(target.uri, config =>
      run(tool("mongorestore"), [
        `--config=${config}`,
        `--archive=${file}`,
        "--gzip",
        `--nsInclude=${part.database}.*`,
        ...remap,
        "--drop",
        "--quiet"
      ])
    );
    const actual = await mongoCounts(connection, target.database);
    const problems = [];
    for (const [name, count] of Object.entries(part.collections)) {
      const low = Math.min(count, part.collectionsBefore?.[name] ?? count);
      const high = Math.max(count, part.collectionsBefore?.[name] ?? count);
      if (!(actual[name] >= low && actual[name] <= high))
        problems.push(`${name} ${actual[name] ?? 0}, expected ${count}`);
    }
    if (problems.length) throw fail(`document counts differ: ${problems.slice(0, 5).join("; ")}`);
  });
  return `${target.where}, ${Object.keys(part.collections).length} collections match`;
};

/* ---- Files ---- */

/* The school's folder is replaced; the previous one is kept under .pre-restore/ */
const restoreFiles = async (part, folders) => {
  const file = await checkFile(part);
  const root = path.resolve(env.storage.localDir);
  const staging = path.join(root, `.restore-${process.pid}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    await run("tar", ["-xzf", file, "-C", staging], { env: { COPYFILE_DISABLE: "1" } });
    const extracted = countFiles(staging);
    if (extracted !== part.fileCount) throw fail(`${extracted} files extracted, the backup holds ${part.fileCount}`);
    const kept = path.join(root, ".pre-restore", new Date().toISOString().replace(/[:.]/g, "-"));
    for (const folder of folders) {
      const live = path.join(root, folder);
      if (fs.existsSync(live)) {
        fs.mkdirSync(kept, { recursive: true });
        fs.renameSync(live, path.join(kept, folder));
      }
      if (fs.existsSync(path.join(staging, folder))) fs.renameSync(path.join(staging, folder), live);
    }
    return `${extracted} file(s) into ${root}${fs.existsSync(kept) ? ` (previous files kept in ${kept})` : ""}`;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
};

/* ---- the run ---- */

const step = async (label, fn) => {
  const t0 = Date.now();
  try {
    record(label, true, `${await fn()} (${seconds(Date.now() - t0)})`);
  } catch (error) {
    record(label, false, error.expected ? error.message : error.stack);
  }
};

const confirm = async plan => {
  if (args.yes || process.env.RESTORE_CONFIRM === "yes") return;
  console.log(`\nThis REPLACES the data of:\n  ${plan.join("\n  ")}\n`);
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Type "restore" to continue: ');
  prompt.close();
  if (answer.trim() !== "restore") throw fail("cancelled");
};

const main = async () => {
  const t0 = Date.now();
  const manifest = await loadManifest();
  const full = codes.length === 0;
  const wanted = full ? manifest.schools : codes.map(code => code.toUpperCase());
  const schools = full
    ? manifest.schools
    : wanted.map(code => manifest.schools.find(school => school.code === code) ?? code);
  const unknown = schools.filter(school => typeof school === "string");
  if (unknown.length) throw fail(`not in this backup: ${unknown.join(", ")}`);

  const useMongo = !args["skip-mongo"] && manifest.options.mongo;
  const useFiles = !args["skip-files"] && manifest.options.files === "local";
  /* Every file this run needs, checked before anything is dropped */
  const needed = [
    ...(full ? [manifest.platform.postgres, useFiles && manifest.otherFiles] : []),
    ...schools.flatMap(school => [school.postgres, useMongo && school.mongo, useFiles && school.files])
  ].filter(part => part?.file);
  for (const part of needed) await checkFile(part);
  const sums = fs.readFileSync(path.join(source, SUMS), "utf8");
  for (const part of needed) {
    if (!sums.includes(`${part.sha256}  ${part.file}`)) throw fail(`${part.file} is not listed in ${SUMS}`);
  }
  await toolVersion("pg_restore");
  if (useMongo) await toolVersion("mongorestore");

  /* Never a restore into a database marked for another environment (AUD-018) */
  const marker = await assertWritableEnvironment(platformAdminUrl(), env.appEnv, "restore");
  const plan = [
    ...(full ? [`platform registry ${pgTarget(platformAdminUrl()).where}`] : []),
    ...schools.map(
      school =>
        `school ${school.code}: PostgreSQL ${school.databaseName}${useMongo ? ", MongoDB" : ""}${useFiles ? ", files" : ""}`
    ),
    ...(args.relocate ? ["(--relocate: every school onto this environment's servers, never a school's own)"] : [])
  ];
  await confirm(plan);
  console.log(`Restoring ${manifest.name} (taken ${manifest.startedAt})`);

  /* 1. The registry first: on an empty server it creates the list the schools join */
  if (full) {
    await step("platform postgres", () =>
      restorePostgres(manifest.platform.postgres, platformAdminUrl(), { shared: true })
    );
    if (results.at(-1).ok === false) throw fail("the platform registry did not restore; stopping before the schools");
    /* The database was recreated: it keeps the environment marker it had (a dump has none) */
    if (marker) {
      await withPg(platformAdminUrl(), client =>
        client.query(
          `COMMENT ON DATABASE ${quoteIdent(pgTarget(platformAdminUrl()).database)} IS 'school_environment=${marker}'`
        )
      );
    }
    if (useMongo && manifest.platform.mongo?.file) {
      await step("platform mongo", () =>
        restoreMongo(manifest.platform.mongo, {
          ...schoolMongo({ mongoDatabaseName: manifest.platform.mongoDatabase })
        })
      );
    }
  }

  /* 2. Each school: where the live registry says it lives now (it may have moved), else
     where the backup says; a school the registry lost gets its row back */
  for (const school of schools) {
    let live;
    try {
      live = await withPg(platformAdminUrl(), async client => {
        const db = drizzle({ client });
        const [row] = await db.select().from(platformTenants).where(eq(platformTenants.code, school.code)).limit(1);
        /* --relocate: a school on its own servers comes to this environment's servers */
        if (row && args.relocate && (row.databaseUrl || row.mongoUrl)) {
          const [moved] = await db
            .update(platformTenants)
            .set({ databaseUrl: null, mongoUrl: null })
            .where(eq(platformTenants.id, row.id))
            .returning();
          console.log(`  ${school.code}: relocated onto this environment's servers (its own servers are not touched)`);
          return moved;
        }
        if (row) return row;
        const values = {
          ...school.registry,
          ...(args.relocate && { databaseUrl: null, mongoUrl: null }),
          createdAt: new Date(school.registry.createdAt),
          updatedAt: new Date(school.registry.updatedAt)
        };
        const [inserted] = await db.insert(platformTenants).values(values).returning();
        console.log(`  ${school.code}: added back to the registry from the backup`);
        return inserted;
      });
    } catch (error) {
      record(`${school.code} registry`, false, error.message);
      continue;
    }
    await step(`${school.code} postgres`, () =>
      restorePostgres(school.postgres, schoolAdminUrl(live), { shared: !live.databaseUrl })
    );
    if (useMongo && school.mongo?.file) {
      await step(`${school.code} mongo`, () => restoreMongo(school.mongo, schoolMongo(live)));
    } else if (useMongo) record(`${school.code} mongo`, false, "no MongoDB archive in the backup for this school");
    if (useFiles && school.files?.file) {
      await step(`${school.code} files`, () => restoreFiles(school.files, school.files.folders));
    }
  }
  if (full && useFiles && manifest.otherFiles?.file) {
    await step("other files", () => restoreFiles(manifest.otherFiles, manifest.otherFiles.folders));
  }

  const failed = results.filter(result => !result.ok);
  console.log(
    `\n${failed.length ? "RESTORE FAILED" : "Restore verified"}: ${results.length - failed.length} of ${results.length} part(s) restored and checked in ${seconds(Date.now() - t0)}.`
  );
  if (failed.length) throw fail(`not restored: ${failed.map(result => result.label).join(", ")}`);
  const directory = full
    ? "npm run directory:rebuild"
    : schools.map(school => `npm run directory:rebuild -- --code ${school.code}`).join(", ");
  console.log(
    `Next: npm run db:migrate (an older backup needs newer migrations), npm run mongo:sync-indexes, ${directory}.`
  );
  if (!useMongo && manifest.options.mongo) console.log("MongoDB was NOT restored (--skip-mongo).");
};

try {
  await main();
  process.exit(0);
} catch (error) {
  console.error(`RESTORE FAILED: ${error.expected ? error.message : error.stack}`);
  process.exit(1);
}
