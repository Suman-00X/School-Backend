/* Operator CLI: suspend a school, or resume it (AUD-038).

     npm run school:suspend -- --code GVS --reason "Unpaid since April"
     npm run school:suspend -- --code GVS --resume

   Suspended: the school's users are told "This school's access is suspended — contact your
   school office." when they sign in or use the app, every session ends, its jobs wait.
   Nothing is deleted. Written to the platform audit trail. */
import { parseArgs } from "node:util";
import { fail, withPlatform } from "./lib/platformCli.js";

const { values: args } = parseArgs({
  options: { code: { type: "string" }, reason: { type: "string" }, resume: { type: "boolean", default: false } }
});
if (!args.code) fail("suspend-school", "--code is required");
if (!args.resume && !args.reason?.trim()) fail("suspend-school", "--reason is required to suspend");

await withPlatform("suspend-school", async ({ suspensionService, actor, school }) => {
  const record = await school(args.code);
  const result = args.resume
    ? await suspensionService.resume(actor, record.id)
    : await suspensionService.suspend(actor, record.id, { reason: args.reason.trim() });
  console.log(`${result.name} (${result.code}) is now ${result.status}`);
});
