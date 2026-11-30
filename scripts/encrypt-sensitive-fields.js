/* One-off (AUD-065): encrypt the high-risk values written before field encryption covered
   them, in every school's database (or one): students' PEN, APAAR id, social category and
   religion, parents' annual income, transport drivers' licence numbers. Safe to run again
   (encrypted values are skipped). Needs the DATA_ENCRYPTION_KEY the API uses.

     node scripts/encrypt-sensitive-fields.js --dry-run       # rows still plain, per school
     node scripts/encrypt-sensitive-fields.js [--school DEMO]

   Run it right after `npm run db:migrate` of the release that adds the digest columns: until
   then, PEN and APAAR uniqueness for older rows is checked by the API only. */
import { parseArgs } from "node:util";
import { closePostgres, initPostgres } from "../src/common/database/postgres.js";
import { listTenantRecords, runInTenant } from "../src/common/tenancy/context.js";
import * as schema from "../src/database.schema.js";

const { values: args } = parseArgs({
  options: { school: { type: "string" }, "dry-run": { type: "boolean", default: false } }
});

const { encryptExistingFields } = await import("../src/modules/privacy/shared/services/fieldEncryptionBackfill.js");

initPostgres(schema);
const failed = [];
try {
  const schools = (await listTenantRecords()).filter(s => !args.school || s.code === args.school.toUpperCase());
  if (!schools.length) throw new Error(args.school ? `No school with the code ${args.school}` : "No schools");
  for (const school of schools) {
    try {
      const counts = await runInTenant(school.id, () => encryptExistingFields(school.id, { dryRun: args["dry-run"] }));
      const text = Object.entries(counts)
        .map(([table, n]) => `${table} ${n}`)
        .join(", ");
      console.log(`${school.code}: ${args["dry-run"] ? "still plain" : "encrypted"}: ${text}`);
    } catch (error) {
      failed.push(school.code);
      console.error(`${school.code}: FAILED: ${error.message}`);
    }
  }
  if (failed.length) {
    console.error(`Encryption backfill failed for ${failed.join(", ")}`);
    process.exitCode = 1;
  }
} finally {
  await closePostgres();
}
