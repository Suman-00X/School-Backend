/* Builds every MongoDB schema index in every school's database, and drops indexes no
   longer declared in a schema. Run after deploys that change Mongo indexes. A school that
   fails (an index that cannot be built over duplicates, a suspended school) is reported and
   skipped; the others are still synced, and the exit code is 1. */
import { closeMongo, connectMongo, modelsOn } from "../src/common/database/mongo.js";
import { closePostgres, initPostgres } from "../src/common/database/postgres.js";
import { listTenantRecords, runInTenant, tenantMongo } from "../src/common/tenancy/context.js";
import * as schema from "../src/database.schema.js";
import { loadMongoModels } from "./lib/mongoModels.js";

await loadMongoModels();
initPostgres(schema);
await connectMongo();
const failed = [];
try {
  for (const school of await listTenantRecords()) {
    try {
      await runInTenant(school.id, async () => {
        for (const model of modelsOn(tenantMongo())) {
          const dropped = await model.syncIndexes();
          console.log(
            `${school.code} ${model.modelName}: synced${dropped?.length ? `, dropped ${dropped.join(", ")}` : ""}`
          );
        }
      });
    } catch (error) {
      failed.push(school.code);
      console.error(`${school.code}: FAILED: ${error.message}`);
    }
  }
  if (failed.length) {
    console.error(`Index sync failed for ${failed.join(", ")}`);
    process.exitCode = 1;
  }
} finally {
  await closeMongo();
  await closePostgres();
}
