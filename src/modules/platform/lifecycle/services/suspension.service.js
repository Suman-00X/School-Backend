import { revokeTenantTokens } from "../../../../common/auth/revocation.js";
import { conflict } from "../../../../common/http/errors.js";
import { relayOutbox } from "../../../../common/jobs/queue.js";
import { logger } from "../../../../common/logging/logger.js";
import { forgetTenantRecord, refreshTenantRecord, runInTenant } from "../../../../common/tenancy/context.js";
import { sessionService } from "../../../auth/index.js";
import { platformAudit } from "../../audit/index.js";
import { schoolRepository } from "../../schools/repositories/school.repository.js";
import { schoolService } from "../../schools/index.js";

/* Suspend and resume a school (AUD-038).

   Suspended: every request with a token of the school, and every sign-in with a right
   password, answers 403 SCHOOL_SUSPENDED ("This school's access is suspended — contact your
   school office."); a wrong password still gets the usual 401. Every session is ended and
   every token issued before the suspension stays dead after a resume. The school's jobs wait
   (common/jobs/queue.js) and its scheduled work skips it. Nothing is deleted. */
export const suspensionService = {
  suspend: async (actor, schoolId, { reason }, client = {}) => {
    const school = await schoolService.findOrFail(schoolId);
    if (school.status === "SUSPENDED") throw conflict(`${school.name} is already suspended`);
    await schoolRepository.update(schoolId, { status: "SUSPENDED", suspendedAt: new Date(), suspensionReason: reason });
    /* Every process reads the registry through the shared cache: drop the cached entry first */
    await refreshTenantRecord(schoolId);
    await revokeTenantTokens(schoolId);
    const sessionsEnded = await runInTenant(
      schoolId,
      () => sessionService.revokeEveryone({ tenantId: schoolId, role: "SYSTEM" }, "SCHOOL_SUSPENDED"),
      { allowSuspended: true }
    );
    /* This process's connections to it are closed (others close theirs when idle) */
    await forgetTenantRecord(schoolId);
    logger.warn({ tenant: school.code, sessionsEnded }, "School suspended");
    await platformAudit.record({
      actor,
      client,
      action: "school.suspend",
      school,
      details: { reason, sessionsEnded }
    });
    return schoolService.get(schoolId);
  },

  resume: async (actor, schoolId, client = {}) => {
    const school = await schoolService.findOrFail(schoolId);
    if (school.deletionDueAt) throw conflict(`${school.name} is due to be deleted. Cancel the deletion first.`);
    if (school.status !== "SUSPENDED") throw conflict(`${school.name} is not suspended`);
    await schoolRepository.update(schoolId, { status: "ACTIVE", suspendedAt: null, suspensionReason: null });
    await refreshTenantRecord(schoolId);
    /* Jobs queued for it while suspended run again; its outbox is handed to the queue now */
    await relayOutbox({ tenantIds: [schoolId] }).catch(error =>
      logger.warn({ err: error, tenant: school.code }, "Outbox relay after resuming failed; the sweep will retry")
    );
    logger.info({ tenant: school.code }, "School resumed");
    const suspendedDays = school.suspendedAt
      ? Math.round((Date.now() - new Date(school.suspendedAt).getTime()) / 86_400_000)
      : null;
    await platformAudit.record({ actor, client, action: "school.resume", school, details: { suspendedDays } });
    await platformAudit.recordInSchool({
      actor,
      client,
      action: "school.resume",
      school,
      summary: "School access resumed by the platform"
    });
    return schoolService.get(schoolId);
  }
};
