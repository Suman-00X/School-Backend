/* The API's least-privilege PostgreSQL role (docs/OPERATIONS.md › Database roles).

     DATABASE_APP_PASSWORD=… node scripts/db-roles.js --create      # create/update the role, grant everywhere
     node scripts/db-roles.js --grant                               # grants only (platform + every school)
     node scripts/db-roles.js --check                               # is DATABASE_URL's role least-privileged?

   --create and --grant run as POSTGRES_ADMIN_URL (the owner) on the platform database and
   every registered school; the role is DATABASE_APP_ROLE (default school_app). Afterwards
   put the role in DATABASE_URL for the API and worker, keep POSTGRES_ADMIN_URL away from
   them, and keep DATABASE_APP_ROLE set where `db:migrate` runs (every run re-grants, so new
   tables and new schools are covered). --check connects with DATABASE_URL to the platform
   and every school and exits 1 if that role is a superuser, can create databases or roles,
   owns a database or a table, or may TRUNCATE (it reads the catalogs; it tries nothing). */
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    create: { type: "boolean", default: false },
    grant: { type: "boolean", default: false },
    check: { type: "boolean", default: false }
  }
});
if (!args.create && !args.grant && !args.check) {
  console.error("Usage: node scripts/db-roles.js --create | --grant | --check");
  process.exit(1);
}

const { default: env } = await import("../src/common/config/env.config.js");
const { createRuntimeRole, grantRuntimeRole, privilegeProblems } = await import("../src/common/tenancy/roles.js");
const { platformAdminUrl, schoolAdminUrl } = await import("../src/common/tenancy/adminUrls.js");
const { databaseUrlFor } = await import("../src/common/tenancy/context.js");
const { withPg } = await import("./lib/backup/common.js");
const { drizzle } = await import("drizzle-orm/node-postgres");
const { platformTenants } = await import("../src/common/tenancy/registry.schema.js");

const role = env.migrations.appRole ?? "school_app";
/* On a first start the registry has no tables yet: then there are no schools to grant in */
const schools = await withPg(platformAdminUrl(), async client => {
  const { rows } = await client.query("SELECT to_regclass('public.platform_tenants') IS NOT NULL AS ok");
  return rows[0].ok ? drizzle({ client }).select().from(platformTenants).orderBy(platformTenants.code) : [];
});
let failed = false;

if (args.create) {
  const password = process.env.DATABASE_APP_PASSWORD;
  if (!password) {
    console.error("Set DATABASE_APP_PASSWORD (the runtime role's password)");
    process.exit(1);
  }
  const outcome = await withPg(platformAdminUrl(), client => createRuntimeRole(client, role, password));
  console.log(`Role ${role} ${outcome}`);
}

if (args.create || args.grant) {
  const targets = [["platform", platformAdminUrl()], ...schools.map(record => [record.code, schoolAdminUrl(record)])];
  for (const [name, url] of targets) {
    try {
      await withPg(url, client => grantRuntimeRole(client, role));
      console.log(`${name}: granted to ${role}`);
    } catch (error) {
      failed = true;
      console.error(`${name}: FAILED ${error.message}`);
    }
  }
}

if (args.check) {
  const targets = [["platform", env.databaseUrl], ...schools.map(record => [record.code, databaseUrlFor(record)])];
  for (const [name, url] of targets) {
    try {
      const problems = await withPg(url, privilegeProblems);
      if (problems.length) failed = true;
      console.log(`${name}: ${problems.length ? `NOT least-privileged: ${problems.join("; ")}` : "least-privileged"}`);
    } catch (error) {
      failed = true;
      console.error(`${name}: FAILED ${error.message}`);
    }
  }
}
process.exit(failed ? 1 : 0);
