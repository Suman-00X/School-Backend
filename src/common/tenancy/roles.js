import { plural } from "../utils/format.util.js";
/* Least-privilege database role for the API and worker (docs/OPERATIONS.md › Database roles).

   The role that owns the databases (POSTGRES_ADMIN_URL) creates them, runs the migrations
   and the backups. The runtime role (DATABASE_APP_ROLE, used in DATABASE_URL) may only read
   and write rows: it owns nothing, so it cannot alter or drop tables or switch the ledger's
   append-only and archive triggers off, it has no TRUNCATE, it cannot create databases or
   roles, and it cannot set session_replication_role (superuser only). */

const NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const quoted = role => {
  if (!NAME.test(role)) throw new Error(`Invalid role name ${role}`);
  return `"${role}"`;
};

/* Create (or update the password of) the runtime role. client: an owner/admin connection. */
export const createRuntimeRole = async (client, role, password) => {
  const name = quoted(role);
  const { rowCount } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
  const options = "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS";
  const secret = password ? ` PASSWORD ${client.escapeLiteral(password)}` : "";
  await client.query(`${rowCount ? "ALTER" : "CREATE"} ROLE ${name} ${options}${secret}`);
  return rowCount ? "updated" : "created";
};

/* Grants in the database `client` is connected to, as the role that owns its tables.
   Idempotent; run after every migration (migrator.js does) and after a restore. The
   default privileges cover tables later migrations create. */
export const grantRuntimeRole = async (client, role) => {
  const name = quoted(role);
  const { rows } = await client.query("SELECT current_database() AS db, current_user AS owner");
  const db = `"${rows[0].db.replace(/"/g, '""')}"`;
  const owner = `"${rows[0].owner.replace(/"/g, '""')}"`;
  const statements = [
    `GRANT CONNECT, TEMPORARY ON DATABASE ${db} TO ${name}`,
    /* Only the owner creates objects (already the default from PostgreSQL 15) */
    "REVOKE CREATE ON SCHEMA public FROM PUBLIC",
    `GRANT USAGE ON SCHEMA public TO ${name}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${name}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${name}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${name}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${name}`,
    /* Never TRUNCATE (the ledgers' guards are row and statement triggers the owner keeps) */
    `REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM ${name}`
  ];
  const { rows: drizzle } = await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ok");
  /* The version gate reads the migration history */
  if (drizzle[0].ok) {
    statements.push(
      `GRANT USAGE ON SCHEMA drizzle TO ${name}`,
      `GRANT SELECT ON drizzle.__drizzle_migrations TO ${name}`
    );
  }
  for (const statement of statements) await client.query(statement);
};

/* What the connected role is allowed to do that it should not (empty: least privilege).
   Reads the catalogs only: nothing is attempted. */
export const privilegeProblems = async client => {
  const problems = [];
  const { rows } = await client.query(
    `SELECT current_user AS role, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolbypassrls,
            pg_get_userbyid(d.datdba) = current_user AS owns_database
       FROM pg_roles r, pg_database d WHERE r.rolname = current_user AND d.datname = current_database()`
  );
  const me = rows[0];
  if (me.rolsuper) problems.push(`${me.role} is a superuser`);
  if (me.rolcreatedb) problems.push(`${me.role} can create databases`);
  if (me.rolcreaterole) problems.push(`${me.role} can create roles`);
  if (me.rolbypassrls) problems.push(`${me.role} bypasses row-level security`);
  if (me.owns_database) problems.push(`${me.role} owns the database`);
  const { rows: owned } = await client.query(
    "SELECT count(*)::int AS n FROM pg_tables WHERE tableowner = current_user AND schemaname NOT IN ('pg_catalog', 'information_schema')"
  );
  if (owned[0].n)
    problems.push(`${me.role} owns ${plural(owned[0].n, "table")}: it could alter them or disable their triggers`);
  const { rows: truncate } = await client.query(
    `SELECT count(*)::int AS n FROM pg_tables
      WHERE schemaname = 'public' AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'TRUNCATE')`
  );
  if (truncate[0].n) problems.push(`${me.role} may TRUNCATE ${plural(truncate[0].n, "table")}`);
  return problems;
};
