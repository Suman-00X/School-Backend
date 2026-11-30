import env from "../config/env.config.js";
import { decryptField } from "../crypto/fieldEncryption.js";

/* Direct connections as the role that owns the databases (POSTGRES_ADMIN_URL), for
   migrations, backups and restores. They need session features a transaction pooler does
   not keep, and rights the API's own role should not have (docs/OPERATIONS.md, "Database
   roles"). The platform database and the schools' databases on the shared server are
   reached by swapping the database name in POSTGRES_ADMIN_URL; a school with its own
   server ("bring your own database") uses its own connection string. */

const withDatabase = (url, database) => {
  const parsed = new URL(url);
  parsed.pathname = `/${encodeURIComponent(database)}`;
  return parsed.toString();
};

/* The platform registry's database name, from DATABASE_URL */
export const platformDatabaseName = () => decodeURIComponent(new URL(env.databaseUrl).pathname.slice(1));

export const adminUrlFor = databaseName => withDatabase(env.tenancy.postgresAdminUrl, databaseName);

export const platformAdminUrl = () => adminUrlFor(platformDatabaseName());

/* record: a platform_tenants row (camelCase, as drizzle returns it) */
export const schoolAdminUrl = record =>
  record.databaseUrl ? decryptField(record.databaseUrl) : adminUrlFor(record.databaseName);

/* The server's maintenance database, for CREATE / DROP DATABASE */
export const maintenanceUrl = () => adminUrlFor("postgres");
