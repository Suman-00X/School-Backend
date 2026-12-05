/* Operator CLI: change a school's code (AUD-038).

     npm run school:recode -- --code GVS --new GVPS

   Sign-in and links take the new code; the old one keeps working as a former code and is never
   given to another school. The databases keep their names. Written to the platform audit trail. */
import { parseArgs } from "node:util";
import { fail, withPlatform } from "./lib/platformCli.js";

const { values: args } = parseArgs({ options: { code: { type: "string" }, new: { type: "string" } } });
if (!args.code || !args.new) fail("recode-school", "--code and --new are required");
const next = args.new.trim().toUpperCase();
if (!/^[A-Z0-9-]{2,20}$/.test(next)) fail("recode-school", "--new must be 2-20 letters, digits or dashes");

await withPlatform("recode-school", async ({ recodeService, actor, school }) => {
  const record = await school(args.code);
  const result = await recodeService.recode(actor, record.id, { code: next, confirmCode: record.code });
  console.log(`${result.name} is now ${result.code} (former codes: ${result.formerCodes.join(", ")})`);
});
