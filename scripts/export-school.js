/* Operator CLI: export one school's data (AUD-038).

     npm run school:export -- --code GVS

   Writes one .tar.gz to object storage (platform-exports/<id>.tar.gz): every PostgreSQL table as
   CSV, every MongoDB collection as JSON lines, the uploaded files and a manifest. Prints a
   download link that lasts PLATFORM_EXPORT_LINK_MINUTES. Works for a suspended school. Written
   to the platform audit trail; the archive is removed after PLATFORM_EXPORT_RETENTION_DAYS. */
import { parseArgs } from "node:util";
import { fail, withPlatform } from "./lib/platformCli.js";

const { values: args } = parseArgs({ options: { code: { type: "string" } } });
if (!args.code) fail("export-school", "--code is required");

await withPlatform("export-school", async ({ exportService, actor, school }) => {
  const record = await school(args.code);
  const item = await exportService.request(actor, record.id, {}, { queue: false });
  console.log(`Exporting ${record.name} (${record.code})…`);
  await exportService.run({ exportId: item.id });
  const done = await exportService.get(record.id, item.id);
  if (done.status !== "READY") fail("export-school", `the export failed: ${done.error}`);
  console.log(`Export ${done.id}: ${done.sizeBytes} bytes, sha256 ${done.sha256}`);
  console.log(JSON.stringify(done.contents));
  const link = await exportService.downloadLink(actor, record.id, done.id);
  console.log(`Download (until ${link.expiresAt.toISOString()}): ${link.url}`);
});
