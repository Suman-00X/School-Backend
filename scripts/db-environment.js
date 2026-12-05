/* The platform database's environment marker (AUD-018, docs/HOSTING.md › Environments).

     node scripts/db-environment.js --show                      # the marker and this process's APP_ENV
     APP_ENV=production node scripts/db-environment.js --set production
     node scripts/db-environment.js --ensure                    # mark with APP_ENV if unmarked

   The marker is `school_environment=<name>` in the comment of the platform database (the
   database in DATABASE_URL), written as its owner through POSTGRES_ADMIN_URL. The API, the
   worker and the seeders refuse a database marked differently from their APP_ENV, and
   staging and production refuse an unmarked one (src/common/config/environment.js).
   --set needs APP_ENV to be the same name (a deliberate act, not a typo) and --force to
   change an existing marker. --ensure is for a stack whose database it created itself
   (docker-compose.prod.yml's migrate job): it marks an unmarked database and refuses one
   marked otherwise. */
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    show: { type: "boolean", default: false },
    set: { type: "string" },
    ensure: { type: "boolean", default: false },
    force: { type: "boolean", default: false }
  }
});
if (!args.show && !args.set && !args.ensure) {
  console.error("Usage: node scripts/db-environment.js --show | --set <environment> [--force] | --ensure");
  process.exit(1);
}

const { default: env } = await import("../src/common/config/env.config.js");
const { ENVIRONMENTS, MARKER_QUERY, readMarker } = await import("../src/common/config/environment.js");
const { platformAdminUrl } = await import("../src/common/tenancy/adminUrls.js");
const { quoteIdent, withPg } = await import("./lib/backup/common.js");

const stop = message => {
  console.error(message);
  process.exit(1);
};

await withPg(platformAdminUrl(), async client => {
  const {
    rows: [row]
  } = await client.query(MARKER_QUERY);
  const marker = readMarker(row.comment);
  const where = `platform database "${row.database}"`;
  if (args.show) {
    console.log(
      `${where}: ${marker ? `school_environment=${marker}` : "no environment marker"}; APP_ENV=${env.appEnv}`
    );
    return;
  }

  const wanted = args.set ?? env.appEnv;
  if (!ENVIRONMENTS.includes(wanted)) stop(`Unknown environment "${wanted}": one of ${ENVIRONMENTS.join(", ")}`);
  if (marker === wanted) {
    console.log(`${where} is already marked school_environment=${wanted}`);
    return;
  }
  if (args.set && env.appEnv !== wanted) {
    stop(`Refusing: --set ${wanted} needs APP_ENV=${wanted} in this process (it is ${env.appEnv})`);
  }
  if (marker && !args.force) {
    stop(
      `Refusing: ${where} is marked school_environment=${marker}${args.set ? "; add --force to change it" : ` and this process is APP_ENV=${wanted}`}`
    );
  }
  if (marker && args.ensure) stop(`Refusing: --ensure never changes a marker (${where} is ${marker})`);
  /* COMMENT takes a literal only; the value is from the fixed list above */
  await client.query(`COMMENT ON DATABASE ${quoteIdent(row.database)} IS 'school_environment=${wanted}'`);
  console.log(`${where} marked school_environment=${wanted}${marker ? ` (was ${marker})` : ""}`);
});
process.exit(0);
