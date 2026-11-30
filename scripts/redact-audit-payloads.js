/* One-off (AUD-016, PRIV-003): minimise the audit entries written before the audit trail stopped
   copying request bodies. In every school's MongoDB database (or one), each entry without a
   payloadPolicy gets the payload the audit trail writes today (field names, non-personal values
   only: src/common/audit/redact.js) and a retainUntil (its creation + the school's audit
   retention), after which MongoDB's TTL index removes it. Safe to run again: entries already
   minimised are skipped. Summaries (written for people, may name someone) are left as they are.

     node scripts/redact-audit-payloads.js --dry-run          # counts only
     node scripts/redact-audit-payloads.js [--school DEMO]

   Run once after deploying the change, then `npm run mongo:sync-indexes` (the TTL index). */
import { parseArgs } from "node:util";
import { closeMongo, connectMongo } from "../src/common/database/mongo.js";
import { closePostgres, initPostgres } from "../src/common/database/postgres.js";
import { listTenantRecords, runInTenant } from "../src/common/tenancy/context.js";
import * as schema from "../src/database.schema.js";
import { loadMongoModels } from "./lib/mongoModels.js";

const { values: args } = parseArgs({
  options: { school: { type: "string" }, "dry-run": { type: "boolean", default: false } }
});

await loadMongoModels();
const { minimiseLegacyAuditEntries } = await import("../src/common/audit/minimiseLegacy.js");

initPostgres(schema);
await connectMongo();
const failed = [];
try {
  const schools = (await listTenantRecords()).filter(s => !args.school || s.code === args.school.toUpperCase());
  if (!schools.length) throw new Error(args.school ? `No school with the code ${args.school}` : "No schools");
  for (const school of schools) {
    try {
      await runInTenant(school.id, async () => {
        const { pending, minimised, days } = await minimiseLegacyAuditEntries(school.id, { dryRun: args["dry-run"] });
        const entries = n => `${n} entr${n === 1 ? "y" : "ies"}`;
        console.log(
          args["dry-run"]
            ? `${school.code}: ${entries(pending)} to minimise (retention ${days} days)`
            : `${school.code}: ${entries(minimised)} minimised (retention ${days} days)`
        );
      });
    } catch (error) {
      failed.push(school.code);
      console.error(`${school.code}: FAILED: ${error.message}`);
    }
  }
  if (failed.length) {
    console.error(`Audit minimisation failed for ${failed.join(", ")}`);
    process.exitCode = 1;
  }
} finally {
  await closeMongo();
  await closePostgres();
}
