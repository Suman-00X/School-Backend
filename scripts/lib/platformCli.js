import os from "node:os";

/* Shared by the school lifecycle scripts (suspend, export, delete, re-code): start what the
   platform services need, find the school by code, name the operator for the audit trail
   ("cli:user@host"), and stop cleanly. The scripts call the same services as the admin
   console, so every rule (typed confirmation, export before delete, grace period) and every
   audit entry is the same. */
export const fail = (script, message) => {
  console.error(`${script}: ${message}`);
  process.exit(1);
};

export const withPlatform = async (script, work) => {
  const { startInfrastructure, stopInfrastructure } = await import("../../src/bootstrap.js");
  const { migratePlatformDatabase } = await import("../../src/common/tenancy/provisioning.js");
  await startInfrastructure({ runJobs: false });
  try {
    await migratePlatformDatabase();
    const platform = await import("../../src/modules/platform/index.js");
    const { tenantRecordByCode } = await import("../../src/common/tenancy/context.js");
    const actor = { cli: `${os.userInfo().username}@${os.hostname()}` };
    const school = async code => {
      const record = code ? await tenantRecordByCode(code) : null;
      if (!record) fail(script, `No school with code ${code}`);
      return record;
    };
    await work({ ...platform, actor, school });
  } catch (error) {
    fail(script, error.message);
  } finally {
    await stopInfrastructure();
  }
};
