/* Which environment a database belongs to (AUD-018, docs/HOSTING.md › Environments).

   APP_ENV (development, test, staging, production) says what a process is; the platform
   database says what it is with a marker in its comment, `school_environment=<name>`, set
   once by its owner with `node scripts/db-environment.js --set <name>`. A comment because
   any role can read it (pg_database), only the database's owner can change it (a custom
   ALTER DATABASE ... SET setting needs a superuser on PostgreSQL 15+, which Neon does not
   give), and it needs no schema change. pg_dump leaves it out (it is restored only with
   --create, which restore.js does not use), so a restored copy starts unmarked.

   At start-up (connectPostgres: the API, the worker, seeders, data migrations):
   - a marker that differs from APP_ENV stops the process (development code against the
     production database, or production settings against the development database);
   - staging and production also stop on an unmarked database: a new production database
     is marked once, on purpose, before the first start.
   Operator scripts that write to a database (migrate.js, restore.js) refuse a marker that
   differs from APP_ENV too, but accept an unmarked one (an empty server has nothing yet). */
export const ENVIRONMENTS = ["development", "test", "staging", "production"];
const MARKER = /\bschool_environment=([a-z]+)\b/;

export const readMarker = comment => MARKER.exec(comment ?? "")?.[1] ?? null;

/* null when the process may use this database; otherwise why not */
export const markerProblem = ({ appEnv, marker, database, requireMarker = true }) => {
  if (marker && marker !== appEnv) {
    return `the platform database "${database}" is marked school_environment=${marker}, but this process runs with APP_ENV=${appEnv}. Point the connection strings at the ${appEnv} databases (docs/HOSTING.md › Environments)`;
  }
  if (!marker && requireMarker && (appEnv === "staging" || appEnv === "production")) {
    return `the platform database "${database}" has no environment marker; APP_ENV=${appEnv} needs one. If this really is the ${appEnv} database, mark it once as its owner: APP_ENV=${appEnv} node scripts/db-environment.js --set ${appEnv}`;
  }
  return null;
};

export const MARKER_QUERY =
  "SELECT current_database() AS database, shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = current_database()";

/* query(text) -> rows; throws when the process must not use this database */
export const assertDatabaseEnvironment = async (query, appEnv, { requireMarker = true, action = "start" } = {}) => {
  const [row] = await query(MARKER_QUERY);
  const marker = readMarker(row?.comment);
  const problem = markerProblem({ appEnv, marker, database: row?.database, requireMarker });
  if (problem) throw new Error(`Refusing to ${action}: ${problem}`);
  return marker;
};
