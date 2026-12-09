import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import mongoose from "mongoose";
import pg from "pg";
import env from "../config/env.config.js";
import { encryptField } from "../crypto/fieldEncryption.js";
import { modelsOn } from "../database/mongo.js";
import { tenants } from "../database/platform.schema.js";
import { conflict, unprocessable } from "../http/errors.js";
import { logger } from "../logging/logger.js";
import { defaultNumberGrouping, defaultTimeFormat, plural } from "../utils/format.util.js";
import { adminUrlFor, platformAdminUrl, schoolAdminUrl } from "./adminUrls.js";
import {
  databaseUrlFor,
  forgetSharedMongoHandle,
  listTenantRecords,
  mongoUrlFor,
  platformDb,
  runInTenant,
  tenantMongo,
  tenantRecordByCode
} from "./context.js";
import { PLATFORM_MIGRATIONS, TENANT_MIGRATIONS, migrateDatabase, takeFleetLock } from "./migrator.js";
import { platformTenants } from "./registry.schema.js";

/* Creating and upgrading schools' databases (database per school, D-45). */

export { PLATFORM_MIGRATIONS, TENANT_MIGRATIONS };

const CODE = /^[A-Z0-9-]{2,20}$/;
export const databaseNameFor = code => `${env.tenancy.databasePrefix}${code.toLowerCase().replace(/-/g, "_")}`;

/* Migrations run as the role that owns the databases, over a direct connection
   (POSTGRES_ADMIN_URL with the database swapped; a school on its own server: its own
   string), with a per-database lock and time limits (migrator.js). Safe to repeat. */
export const migrateTenantDatabase = url => migrateDatabase(url, TENANT_MIGRATIONS);

export const migratePlatformDatabase = () => migrateDatabase(platformAdminUrl(), PLATFORM_MIGRATIONS);

/* Every registered school (or `only` these codes), one after another unless `concurrency`
   says otherwise. Stops at the first failing school unless continueOnError: a release must
   not carry on across the fleet with a migration that fails. The schools not reached are
   reported as "not-run". One fleet run at a time (lock on the platform database). */
export const migrateAllTenants = async ({ continueOnError = false, only = [], concurrency = 1 } = {}) => {
  const wanted = only.map(code => code.toUpperCase());
  const records = (await listTenantRecords()).filter(record => !wanted.length || wanted.includes(record.code));
  const missing = wanted.filter(code => !records.some(record => record.code === code));
  const release = await takeFleetLock(platformAdminUrl());
  const results = new Map(records.map(record => [record.code, { code: record.code, status: "not-run" }]));
  for (const code of missing) results.set(code, { code, status: "failed", error: "no such school" });
  let stop = false;
  let next = 0;
  const workerLoop = async () => {
    while (!stop && next < records.length) {
      const record = records[next];
      next += 1;
      try {
        const outcome = await migrateTenantDatabase(schoolAdminUrl(record));
        results.set(record.code, {
          code: record.code,
          status: outcome.applied.length ? "migrated" : "up-to-date",
          ...outcome
        });
        for (const warning of outcome.warnings) logger.warn({ tenant: record.code }, `Migration check: ${warning}`);
      } catch (error) {
        logger.error({ err: error, tenant: record.code }, "School database migration failed");
        results.set(record.code, { code: record.code, status: "failed", error: error.message });
        if (!continueOnError) stop = true;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, records.length || 1)) }, workerLoop));
  } finally {
    await release();
  }
  return [...results.values()];
};

/* A school's MongoDB indexes. With autoIndex off (production) nothing builds them on its own,
   so a new school would have only _id until the next `npm run mongo:sync-indexes`, without
   the unique indexes that make claimOnce and report-card snapshots happen once. Safe to
   repeat: an existing index is left as it is. Builds the models registered in this process
   (the API's routes register all; scripts call loadMongoModels first). -> model names */
export const buildTenantMongoIndexes = tenantId =>
  runInTenant(tenantId, async () => {
    const models = modelsOn(tenantMongo());
    for (const model of models) await model.createIndexes();
    return models.map(model => model.modelName);
  });

/* ---- Before anything is created: where the new school's data would go ---- */

const POSTGRES_URL = /^postgres(ql)?:\/\/[^/?#]+\/[^/?#]+/;
const MONGO_URL = /^mongodb(\+srv)?:\/\/(?:[^@/]*@)?([^/?#]+)\/([^/?#]+)/;

/* Bring-your-own strings must name a server and a database (never quoted back: they hold
   passwords). A MongoDB string without a database would put the school in "test". */
const assertOwnUrls = ({ databaseUrl, mongoUrl }) => {
  if (databaseUrl !== undefined && !POSTGRES_URL.test(databaseUrl)) {
    throw unprocessable("databaseUrl must be a postgres:// connection string that names the school's database");
  }
  if (mongoUrl !== undefined && !MONGO_URL.test(mongoUrl)) {
    throw unprocessable("mongoUrl must be a mongodb:// or mongodb+srv:// string that names the school's database");
  }
};

/* Where a string points (server and database), credentials and options left out. Neon's
   pooled host and its direct host are the same server. */
const postgresTarget = url => {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase().replace("-pooler", "");
  return `${host}:${parsed.port || "5432"}/${decodeURIComponent(parsed.pathname.slice(1))}`;
};
const mongoTarget = url => {
  const [, , hosts, database] = MONGO_URL.exec(url) ?? [];
  return hosts ? `${hosts.toLowerCase()}/${database}` : url;
};

/* No two schools, and no school and the platform registry, may share a database */
const assertNotShared = async ({ code, url, mongo }) => {
  const postgres = postgresTarget(url);
  if (postgres === postgresTarget(env.databaseUrl)) {
    throw conflict("That PostgreSQL database is the platform registry, not a school's database");
  }
  if (mongo && mongoTarget(mongo) === mongoTarget(env.mongoUri)) {
    throw conflict("That MongoDB database is the platform registry, not a school's database");
  }
  for (const record of await listTenantRecords()) {
    if (record.code === code) continue;
    let theirs;
    try {
      theirs = { postgres: postgresTarget(databaseUrlFor(record)), mongo: mongoTarget(mongoUrlFor(record)) };
    } catch {
      continue; /* a registered string that cannot be read is that school's problem, not this one's */
    }
    if (theirs.postgres === postgres) {
      throw conflict(`That PostgreSQL database already belongs to school ${record.code}`);
    }
    if (mongo && theirs.mongo === mongoTarget(mongo)) {
      throw conflict(`That MongoDB database already belongs to school ${record.code}`);
    }
  }
};

const isValidDatabaseName = name => /^[a-z0-9_]{1,63}$/.test(name);

/* On the shared server (POSTGRES_ADMIN_URL) */
const withAdminClient = async work => {
  const client = new pg.Client({ connectionString: env.tenancy.postgresAdminUrl });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};
const databaseExists = name =>
  withAdminClient(
    async client => (await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])).rowCount > 0
  );

/* CREATE DATABASE (an identifier cannot be a query parameter, so the name is validated and
   quoted) */
const createDatabase = async name => {
  if (!isValidDatabaseName(name)) throw unprocessable(`Invalid database name ${name}`);
  await withAdminClient(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (!rowCount) await client.query(`CREATE DATABASE "${name}"`);
  });
};

/* What an existing PostgreSQL database already holds */
const inspectPostgres = async url => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const one = async (text, params) => (await client.query(text, params)).rows[0];
    /* pg_catalog lists every table whatever the connecting role may read
       (information_schema shows only tables with privileges) */
    const { tables } = await one(
      `SELECT count(*)::int AS tables FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`
    );
    const exists = async table => (await one("SELECT to_regclass($1) AS found", [`public.${table}`])).found !== null;
    const ours = await exists("tenants");
    return {
      tables,
      ours,
      profiles: ours ? (await client.query("SELECT code FROM tenants")).rows.map(row => row.code) : [],
      accounts: (await exists("users")) ? (await one("SELECT count(*)::int AS count FROM users")).count : 0
    };
  } finally {
    await client.end();
  }
};

/* An existing database is used only when it is empty, or is this school's own database from
   an earlier attempt that stopped before registering it (schema and profile, no accounts).
   Anything else (another school, accounts, someone else's tables) needs adopt; another
   school's database is never used. */
const assertPostgresUsable = async (url, code, { adopt }) => {
  const found = await inspectPostgres(url);
  if (!found.tables) return;
  const others = found.profiles.filter(profile => profile !== code);
  if (others.length)
    throw conflict(`That PostgreSQL database holds school ${others.join(", ")}; it cannot become ${code}`);
  if (found.ours && !found.accounts) return;
  if (adopt) {
    logger.warn({ tenant: code, ...found }, "Provisioning adopts a database that already holds data");
    return;
  }
  throw conflict(
    found.ours
      ? `That PostgreSQL database already holds school ${code} with ${plural(found.accounts, "account")}. To register it as it is, pass adopt (--adopt)`
      : `That PostgreSQL database is not empty (${found.tables} tables). To use it anyway, pass adopt (--adopt)`
  );
};

/* Nothing writes to a school's MongoDB database before it is registered, so any collection
   there belongs to something else (a deleted school with the same code, another app) */
const assertMongoUsable = async ({ code, mongoUrl, name }, { adopt }) => {
  const connection = mongoUrl
    ? await mongoose.createConnection(mongoUrl).asPromise()
    : mongoose.connection.useDb(name, { useCache: true });
  try {
    const collections = await connection.db.listCollections({}, { nameOnly: true }).toArray();
    if (!collections.length) return;
    if (adopt) {
      logger.warn(
        { tenant: code, collections: collections.length },
        "Provisioning adopts a non-empty MongoDB database"
      );
      return;
    }
    throw conflict(
      `That MongoDB database is not empty (${collections.length} collections). To use it anyway, pass adopt (--adopt)`
    );
  } finally {
    if (mongoUrl) await connection.close();
  }
};

/* The school's profile row in its own database, created unless an earlier attempt did */
const ensureProfile = async (
  url,
  { code, name, timezone, currency, country, timeFormat, numberGrouping, details = {} }
) => {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    const schoolDb = drizzle({ client: pool });
    const [existing] = await schoolDb.select().from(tenants).where(eq(tenants.code, code)).limit(1);
    if (existing) return existing;
    const [profile] = await schoolDb
      .insert(tenants)
      .values({
        id: randomUUID(),
        name: name.trim(),
        code,
        ...(timezone && { timezone }),
        ...(currency && { currency: currency.toUpperCase() }),
        ...(country && { country: country.toUpperCase() }),
        /* Unless given, the country's clock and grouping (India's when no country is given) */
        timeFormat: timeFormat ?? defaultTimeFormat(country ?? "IN"),
        numberGrouping: numberGrouping ?? defaultNumberGrouping(country ?? "IN"),
        address: details.address ?? null,
        contactEmail: details.contactEmail ?? null,
        contactPhone: details.contactPhone ?? null,
        description: details.description ?? null
      })
      .returning();
    return profile;
  } finally {
    await pool.end();
  }
};

/* A new school: its own databases, migrated, with its profile, registered on the platform,
   with its MongoDB indexes.
   - databaseUrl / mongoUrl: the school's own connection strings ("bring your own database");
     without them, databases named school_<code> are created on the shared servers.
   - Everything is checked before anything is created: the strings, that no other school
     (or the platform) uses those databases, that they hold nothing (adopt: use them anyway;
     a database holding another school is always refused).
   - Safe to run again after a failure: before registration it picks up the database and
     profile the earlier attempt made; after it, resume: true finishes the remaining steps
     (migrations, indexes) instead of refusing the existing code.
   - details: more of the profile (address, contactEmail, contactPhone, description).
   - enabledModules: the modules switched on (see moduleSwitches.js); omitted: every module.
   -> { record, profile, resumed } */
export const provisionTenant = async ({
  code,
  name,
  timezone,
  currency,
  country,
  timeFormat,
  numberGrouping,
  details = {},
  enabledModules,
  databaseUrl,
  mongoUrl,
  adopt = false,
  resume = false
}) => {
  const normalised = String(code).trim().toUpperCase();
  if (!CODE.test(normalised)) throw unprocessable("code must be 2-20 letters, digits or dashes");

  const registered = await tenantRecordByCode(normalised);
  if (registered) {
    if (!resume) {
      throw conflict(
        `A school with code ${normalised} already exists. To finish creating it, run again with resume (--resume)`
      );
    }
    if (name && registered.name !== name.trim()) {
      throw conflict(`School ${normalised} is named "${registered.name}", not "${name.trim()}": check the code`);
    }
    const url = databaseUrlFor(registered);
    /* Migrations run as the owner role over its direct connection (adminUrls.js) */
    await migrateTenantDatabase(schoolAdminUrl(registered));
    await buildTenantMongoIndexes(registered.id);
    const profile = await ensureProfile(url, { ...registered, code: normalised });
    logger.info({ tenant: normalised }, "School provisioning resumed");
    return { record: registered, profile, resumed: true };
  }

  assertOwnUrls({ databaseUrl, mongoUrl });
  const databaseName = databaseNameFor(normalised);
  if (!isValidDatabaseName(databaseName)) throw unprocessable(`Invalid database name ${databaseName}`);
  const url = databaseUrl ?? env.tenancy.databaseUrlTemplate.replace("{database}", databaseName);
  const mongo = mongoUrl ?? env.tenancy.mongoUrlTemplate.replace("{database}", databaseName);
  await assertNotShared({ code: normalised, url, mongo });
  /* Inspected as the owner on the shared server: the runtime role cannot read every table */
  if (databaseUrl || (await databaseExists(databaseName)))
    await assertPostgresUsable(databaseUrl ?? adminUrlFor(databaseName), normalised, { adopt });
  await assertMongoUsable({ code: normalised, mongoUrl, name: databaseName }, { adopt });

  if (!databaseUrl) await createDatabase(databaseName);
  await migrateTenantDatabase(databaseUrl ?? adminUrlFor(databaseName));
  const profile = await ensureProfile(url, {
    code: normalised,
    name,
    timezone,
    currency,
    country,
    timeFormat,
    numberGrouping,
    details
  });

  const [record] = await platformDb()
    .insert(platformTenants)
    .values({
      id: profile.id,
      code: normalised,
      name: profile.name,
      databaseName,
      mongoDatabaseName: databaseName,
      databaseUrl: databaseUrl ? encryptField(databaseUrl) : null,
      mongoUrl: mongoUrl ? encryptField(mongoUrl) : null,
      enabledModules: enabledModules ?? null
    })
    .returning();
  const indexed = await buildTenantMongoIndexes(record.id);
  if (!indexed.length) {
    logger.warn(
      { tenant: normalised },
      "No MongoDB model is registered: run npm run mongo:sync-indexes for this school"
    );
  }
  logger.info({ tenant: normalised, database: databaseName, mongoModels: indexed.length }, "School provisioned");
  return { record, profile, resumed: false };
};

/* The opposite of provisionTenant, for a school being deleted (modules/platform/lifecycle):
   its PostgreSQL database is dropped (on its own server, whose database the platform may not
   own: every object in it is removed instead) and its MongoDB database is dropped. Refuses
   anything that is the platform's or another school's. Safe to run again (a retry after a
   failure part-way). The caller removes the registry entry afterwards.
   -> { postgres: "dropped" | "emptied", mongo: "dropped" } */
export const dropTenantDatabases = async record => {
  const url = databaseUrlFor(record);
  const mongo = mongoUrlFor(record);
  if (postgresTarget(url) === postgresTarget(env.databaseUrl) || mongoTarget(mongo) === mongoTarget(env.mongoUri)) {
    throw conflict(`School ${record.code} points at the platform's own database: refusing to drop it`);
  }
  for (const other of await listTenantRecords()) {
    if (other.id === record.id) continue;
    let theirs;
    try {
      theirs = { postgres: postgresTarget(databaseUrlFor(other)), mongo: mongoTarget(mongoUrlFor(other)) };
    } catch {
      continue;
    }
    if (theirs.postgres === postgresTarget(url) || theirs.mongo === mongoTarget(mongo)) {
      throw conflict(`School ${record.code} shares a database with school ${other.code}: refusing to drop it`);
    }
  }

  let postgres;
  if (record.databaseUrl) {
    const client = new pg.Client({ connectionString: schoolAdminUrl(record) });
    await client.connect();
    try {
      await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
      await client.query("DROP SCHEMA IF EXISTS public CASCADE");
      await client.query("CREATE SCHEMA public");
    } finally {
      await client.end();
    }
    postgres = "emptied";
  } else {
    if (!isValidDatabaseName(record.databaseName)) throw unprocessable(`Invalid database name ${record.databaseName}`);
    /* WITH (FORCE): ends the connections still open to it (PostgreSQL 13+) */
    await withAdminClient(client => client.query(`DROP DATABASE IF EXISTS "${record.databaseName}" WITH (FORCE)`));
    postgres = "dropped";
  }

  if (record.mongoUrl) {
    const connection = await mongoose.createConnection(mongo).asPromise();
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  } else {
    const connection = mongoose.connection.useDb(record.mongoDatabaseName, { useCache: false });
    try {
      await connection.dropDatabase();
    } finally {
      forgetSharedMongoHandle(connection);
    }
  }
  logger.warn({ tenant: record.code, postgres }, "School databases dropped");
  return { postgres, mongo: "dropped" };
};
