import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import env from "../config/env.config.js";
import { encryptField } from "../crypto/fieldEncryption.js";
import { modelsOn } from "../database/mongo.js";
import { tenants } from "../database/platform.schema.js";
import { conflict, unprocessable } from "../http/errors.js";
import { logger } from "../logging/logger.js";
import { adminUrlFor, platformAdminUrl, schoolAdminUrl } from "./adminUrls.js";
import { listTenantRecords, platformDb, runInTenant, tenantMongo, tenantRecordByCode } from "./context.js";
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

/* CREATE DATABASE on the shared server (an identifier cannot be a query parameter, so the
   name is validated and quoted) */
const createDatabase = async name => {
  if (!/^[a-z0-9_]{1,63}$/.test(name)) throw unprocessable(`Invalid database name ${name}`);
  const client = new pg.Client({ connectionString: env.tenancy.postgresAdminUrl });
  await client.connect();
  try {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (!rowCount) await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }
};

/* A new school: its own databases, migrated, with its profile, registered on the platform.
   databaseUrl / mongoUrl: the school's own connection strings ("bring your own database");
   without them, databases named school_<code> are created on the shared servers. */
export const provisionTenant = async ({ code, name, timezone, currency, country, databaseUrl, mongoUrl }) => {
  const normalised = String(code).trim().toUpperCase();
  if (!CODE.test(normalised)) throw unprocessable("code must be 2-20 letters, digits or dashes");
  if (await tenantRecordByCode(normalised)) throw conflict(`A school with code ${normalised} already exists`);

  const databaseName = databaseNameFor(normalised);
  if (!databaseUrl) await createDatabase(databaseName);
  const url = databaseUrl ?? env.tenancy.databaseUrlTemplate.replace("{database}", databaseName);
  await migrateTenantDatabase(databaseUrl ?? adminUrlFor(databaseName));

  /* The school's profile row in its own database; reused if a previous attempt got this far */
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  let profile;
  try {
    const schoolDb = drizzle({ client: pool });
    [profile] = await schoolDb.select().from(tenants).where(eq(tenants.code, normalised)).limit(1);
    if (!profile) {
      [profile] = await schoolDb
        .insert(tenants)
        .values({
          id: randomUUID(),
          name: name.trim(),
          code: normalised,
          ...(timezone && { timezone }),
          ...(currency && { currency: currency.toUpperCase() }),
          ...(country && { country: country.toUpperCase() })
        })
        .returning();
    }
  } finally {
    await pool.end();
  }

  const [record] = await platformDb()
    .insert(platformTenants)
    .values({
      id: profile.id,
      code: normalised,
      name: profile.name,
      databaseName,
      mongoDatabaseName: databaseName,
      databaseUrl: databaseUrl ? encryptField(databaseUrl) : null,
      mongoUrl: mongoUrl ? encryptField(mongoUrl) : null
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
  return { record, profile };
};
