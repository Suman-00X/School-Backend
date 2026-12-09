/* Data migration (AR-W3M-1, AUD-143): social category and religion saved as free text before
   the coded lists become the list's code (GENERAL/SC/ST/OBC; HINDU, MUSLIM … OTHER).

     node scripts/data-migrations/0003_coded_category_religion.js --school DEMO --dry-run
     node scripts/data-migrations/0003_coded_category_religion.js --school DEMO
     node scripts/data-migrations/0003_coded_category_religion.js --all          # every active school

   Per school, in batches of 500 students: decrypts each value, maps it with the UDISE+ export's
   pattern tables (scripts/lib/codedStudentValues.js), and writes the code back encrypted. A
   value already a code is skipped, so running it again changes nothing. Values that match no
   pattern are left untouched and listed (school, admission number, field, value) for the office
   to pick from the list by hand. --dry-run reads only: the counts and the list. Allowed in
   production (it is a fix of real data, unlike 0001 and 0002). Exit code 1 if a school failed. */
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    school: { type: "string", multiple: true },
    all: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false }
  }
});
const fail = message => {
  console.error(`0003_coded_category_religion: ${message}`);
  process.exit(1);
};
if (!args.all && !args.school?.length) fail("name the schools (--school CODE, repeatable) or pass --all");
if (args.all && args.school?.length) fail("--all and --school are exclusive");
Object.assign(process.env, { LOG_LEVEL: process.env.LOG_LEVEL ?? "warn" });

const { startInfrastructure, stopInfrastructure } = await import("../../src/bootstrap.js");
const { listTenantRecords, runInTenant } = await import("../../src/common/tenancy/context.js");
const { findTenantByCode } = await import("../../src/common/tenancy/tenant.service.js");
const { recodeStudents } = await import("../lib/codedStudentValues.js");

const dryRun = args["dry-run"];
const failed = [];
try {
  /* No job workers: this process only reads and writes students */
  await startInfrastructure({ runJobs: false });
  const schools = args.all
    ? await listTenantRecords({ status: "ACTIVE" })
    : await Promise.all(
        args.school.map(async code => (await findTenantByCode(code)) ?? fail(`no school with code ${code}`))
      );
  for (const school of schools) {
    try {
      const result = await runInTenant(school.id, () => recodeStudents({ dryRun }));
      const verb = dryRun ? "would recode" : "recoded";
      console.log(
        `${school.code}: ${result.scanned} students with a category or religion; ${verb} ${result.recoded.category} categories and ${result.recoded.religion} religions; ${result.unmatched.length} unmatched` +
          (result.skippedChanged ? `; ${result.skippedChanged} edited meanwhile, left for a re-run` : "")
      );
      for (const { admissionNumber, field, value } of result.unmatched)
        console.log(`  ${school.code}\t${admissionNumber}\t${field}\t${JSON.stringify(value)}`);
    } catch (error) {
      failed.push(school.code);
      console.error(`${school.code}: FAILED: ${error.message}`);
    }
  }
  if (failed.length) {
    console.error(`Failed for ${failed.join(", ")}`);
    process.exitCode = 1;
  }
} finally {
  await stopInfrastructure();
}
