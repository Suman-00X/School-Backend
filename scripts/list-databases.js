/* What a backup covers: the platform registry and every registered school, with where
   each database lives (host and database name, never credentials).

     node scripts/list-databases.js           # a table
     node scripts/list-databases.js --json

   Exits non-zero when the registry cannot be read. scripts/backup.js reads the same list
   itself (it no longer comes through a shell pipe, which hid this failure). */
import { parseArgs } from "node:util";
import { pgTarget } from "./lib/backup/common.js";

const { values: args } = parseArgs({ options: { json: { type: "boolean", default: false } } });

try {
  const { loadInventory } = await import("./lib/backup/inventory.js");
  const inventory = await loadInventory();
  const rows = [
    {
      name: "platform",
      status: "",
      postgres: pgTarget(inventory.platform.postgresUrl).where,
      mongo: inventory.platform.mongo.where
    },
    ...inventory.schools.map(school => ({
      name: school.code,
      status: school.record.status,
      postgres: pgTarget(school.postgresUrl).where,
      mongo: school.mongo.where,
      ownServers: Boolean(school.record.databaseUrl || school.record.mongoUrl)
    }))
  ];
  if (args.json) console.log(JSON.stringify(rows, null, 2));
  else for (const row of rows) console.log([row.name, row.status, row.postgres, row.mongo].join("\t"));
  process.exit(0);
} catch (error) {
  console.error(`list-databases: ${error.message}`);
  process.exit(1);
}
