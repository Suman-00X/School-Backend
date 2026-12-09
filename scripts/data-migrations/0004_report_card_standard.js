/* Data migration (P4, U18): schools whose report card format is still the old standard one
   get today's standard as a new version (the result tile first, ranks out of the students
   ranked, not of the section size).

     node scripts/data-migrations/0004_report_card_standard.js --all --dry-run
     node scripts/data-migrations/0004_report_card_standard.js --all          # every active school
     node scripts/data-migrations/0004_report_card_standard.js --school DEMO  # repeatable

   Only a school whose latest REPORT_CARD version is the old standard character for character
   is changed (scripts/lib/reportCardStandard.js); a school that edited its format keeps it, and
   one that never opened its formats gets today's standard on first use. Saved as the next
   version, noted, with no author, so the school's format history shows it and "restore" brings
   the old one back. Running it again changes nothing. Report cards already published keep the
   format they were printed with. Allowed in production. Exit code 1 if a school failed. */
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    school: { type: "string", multiple: true },
    all: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false }
  }
});
const fail = message => {
  console.error(`0004_report_card_standard: ${message}`);
  process.exit(1);
};
if (!args.all && !args.school?.length) fail("name the schools (--school CODE, repeatable) or pass --all");
if (args.all && args.school?.length) fail("--all and --school are exclusive");
Object.assign(process.env, { LOG_LEVEL: process.env.LOG_LEVEL ?? "warn" });

const { startInfrastructure, stopInfrastructure } = await import("../../src/bootstrap.js");
const { listTenantRecords, runInTenant } = await import("../../src/common/tenancy/context.js");
const { findTenantByCode } = await import("../../src/common/tenancy/tenant.service.js");
const { refreshReportCardStandard } = await import("../lib/reportCardStandard.js");

const dryRun = args["dry-run"];
const SAY = {
  NONE: () => "no report card format yet: today's standard comes with the first use",
  CURRENT: r => `already today's standard (version ${r.version})`,
  CUSTOM: r => `its own format (version ${r.version}): left as it is`,
  WOULD_UPDATE: r => `still the old standard (version ${r.version}): would save today's as version ${r.version + 1}`,
  UPDATED: r => `today's standard saved as version ${r.version} (was the old standard, version ${r.from})`
};
const failed = [];
try {
  /* No job workers: this process only reads and saves formats */
  await startInfrastructure({ runJobs: false });
  const schools = args.all
    ? await listTenantRecords({ status: "ACTIVE" })
    : await Promise.all(
        args.school.map(async code => (await findTenantByCode(code)) ?? fail(`no school with code ${code}`))
      );
  for (const school of schools) {
    try {
      const result = await runInTenant(school.id, () => refreshReportCardStandard(school.id, { dryRun }));
      console.log(`${school.code}: ${SAY[result.state](result)}`);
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
