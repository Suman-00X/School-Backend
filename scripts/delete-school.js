/* Operator CLI: delete a school, in two steps (AUD-038).

     npm run school:delete -- --code GVS --confirm GVS [--reason "Contract ended"]
     npm run school:delete -- --code GVS --confirm GVS --override-export --override-reason "Data handed over on paper"
     npm run school:delete -- --code GVS --cancel
     npm run school:delete -- --run-due                 # what the hourly schedule does
     npm run school:delete -- --list                    # deleted schools (tombstones)

   Step 1 (--confirm with the school's code): the school must be suspended and exported since
   (or --override-export with a reason); the deletion is then due PLATFORM_DELETION_GRACE_DAYS
   later and can be cancelled until then. Step 2 (the hourly schedule, or --run-due): its
   databases, collections and files are removed and a tombstone replaces its registry entry.
   Every step is written to the platform audit trail. */
import { parseArgs } from "node:util";
import { fail, withPlatform } from "./lib/platformCli.js";

const { values: args } = parseArgs({
  options: {
    code: { type: "string" },
    confirm: { type: "string" },
    reason: { type: "string" },
    "override-export": { type: "boolean", default: false },
    "override-reason": { type: "string" },
    cancel: { type: "boolean", default: false },
    "run-due": { type: "boolean", default: false },
    list: { type: "boolean", default: false }
  }
});

await withPlatform("delete-school", async ({ deletionService, actor, school }) => {
  if (args.list) {
    for (const row of await deletionService.tombstones()) {
      console.log(`${row.code}\t${row.name}\tdeleted ${row.deletedAt.toISOString()}\texport ${row.exportId ?? "none"}`);
    }
    return;
  }
  if (args["run-due"]) {
    const results = await deletionService.runDue({ actor });
    if (!results.length) console.log("No deletion is due");
    for (const result of results)
      console.log(`${result.code}: ${result.deleted ? "deleted" : `failed (${result.error})`}`);
    return;
  }
  if (!args.code) fail("delete-school", "--code is required");
  const record = await school(args.code);
  if (args.cancel) {
    await deletionService.cancel(actor, record.id);
    console.log(`The deletion of ${record.name} (${record.code}) is cancelled; it stays suspended`);
    return;
  }
  if (!args.confirm) fail("delete-school", `--confirm ${record.code} is required (the school's code, typed again)`);
  const result = await deletionService.request(actor, record.id, {
    confirmCode: args.confirm,
    reason: args.reason,
    overrideExport: args["override-export"],
    overrideReason: args["override-reason"]
  });
  console.log(`${result.name} (${result.code}) will be deleted on ${new Date(result.deletion.dueAt).toISOString()}`);
});
