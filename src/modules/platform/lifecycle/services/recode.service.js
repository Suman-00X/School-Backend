import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { tenants } from "../../../../common/database/platform.schema.js";
import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { schoolAdminUrl } from "../../../../common/tenancy/adminUrls.js";
import { refreshTenantRecord, tenantRecord } from "../../../../common/tenancy/context.js";
import { invalidateTenant } from "../../../../common/tenancy/tenant.service.js";
import { platformAudit } from "../../audit/index.js";
import { schoolRepository } from "../../schools/repositories/school.repository.js";
import { schoolService } from "../../schools/index.js";

/* Change a school's code (AUD-038). The registry (which sign-in reads) and the school's own
   profile take the new code; the old one is kept as a former code, so links already sent
   (invitations, password resets name the school by code) and people typing the old code still
   reach the school, and no other school can take it. The databases keep their names
   (school_<old code>): the registry says where a school's data lives, the code is only its
   name for people. */
export const recodeService = {
  recode: async (actor, schoolId, { code, confirmCode }, client = {}) => {
    const school = await schoolService.findOrFail(schoolId);
    if (
      String(confirmCode ?? "")
        .trim()
        .toUpperCase() !== school.code
    ) {
      throw unprocessable(`Type the school's current code (${school.code}) to confirm`);
    }
    if (code === school.code) throw unprocessable(`${school.code} is already the school's code`);
    if (await schoolRepository.codeTaken(code, { exceptId: schoolId })) {
      throw conflict(`The code ${code} is taken (or was used by another school before)`);
    }
    const formerCodes = [...new Set([...(school.formerCodes ?? []).filter(former => former !== code), school.code])];
    await schoolRepository.update(schoolId, { code, formerCodes });
    /* The school's own profile row (also while suspended: a direct connection as the owner) */
    const record = await tenantRecord(schoolId);
    const pool = new pg.Pool({ connectionString: schoolAdminUrl(record ?? school), max: 1 });
    try {
      await drizzle({ client: pool }).update(tenants).set({ code }).where(eq(tenants.id, schoolId));
    } finally {
      await pool.end();
    }
    await Promise.all([refreshTenantRecord(schoolId), invalidateTenant(schoolId)]);
    logger.info({ from: school.code, to: code }, "School re-coded");
    await platformAudit.record({
      actor,
      client,
      action: "school.recode",
      school: { id: schoolId, code },
      details: { from: school.code, to: code }
    });
    if (school.status === "ACTIVE") {
      await platformAudit.recordInSchool({
        actor,
        client,
        action: "school.recode",
        school: { id: schoolId, code },
        summary: `School code changed from ${school.code} to ${code} by the platform`
      });
    }
    return schoolService.get(schoolId);
  }
};
