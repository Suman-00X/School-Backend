import env from "../../../../common/config/env.config.js";
import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { storage } from "../../../../common/storage/storage.js";
import { forgetTenantRecord, refreshTenantRecord } from "../../../../common/tenancy/context.js";
import { dropTenantDatabases } from "../../../../common/tenancy/provisioning.js";
import { invalidateTenant } from "../../../../common/tenancy/tenant.service.js";
import { platformAudit } from "../../audit/index.js";
import { schoolRepository } from "../../schools/repositories/school.repository.js";
import { schoolService } from "../../schools/index.js";
import { schoolExportRepository } from "../repositories/schoolExport.repository.js";
import { tombstoneRepository } from "../repositories/tombstone.repository.js";
import { actorLabel } from "../utils/actor.util.js";

/* Delete a school (AUD-038), in two steps:
   1. Confirm: the school must be suspended, the operator types its code, and an export made
      since the suspension must exist (or the operator says, with a reason, to delete without
      one). The deletion is then due PLATFORM_DELETION_GRACE_DAYS later and can be cancelled
      until then; the school stays suspended.
   2. On the due date (hourly schedule, or the CLI): its PostgreSQL and MongoDB databases are
      dropped, its files removed, and its registry entry (with its login directory rows)
      replaced by a tombstone: code, name, dates, who asked, which export. Nothing else of it is
      kept anywhere; its consent records and every other record go with its databases. */

const DAY_MS = 86_400_000;

const tombstoneView = row => ({
  id: row.id,
  code: row.code,
  name: row.name,
  schoolCreatedAt: row.schoolCreatedAt,
  deletionRequestedAt: row.deletionRequestedAt,
  deletionRequestedBy: row.deletionRequestedBy,
  deletedAt: row.deletedAt,
  exportId: row.exportId,
  exportOverridden: row.exportOverridden
});

export const deletionService = {
  request: async (actor, schoolId, { confirmCode, reason, overrideExport = false, overrideReason }, client = {}) => {
    const school = await schoolService.findOrFail(schoolId);
    if (school.status !== "SUSPENDED") throw conflict(`Suspend ${school.name} before deleting it`);
    if (school.deletionDueAt) throw conflict(`${school.name} is already due to be deleted`);
    if (
      String(confirmCode ?? "")
        .trim()
        .toUpperCase() !== school.code
    ) {
      throw unprocessable(`Type the school's code (${school.code}) to confirm the deletion`);
    }
    const latest = await schoolExportRepository.latestReady(schoolId);
    const exported =
      latest && school.suspendedAt && new Date(latest.createdAt) >= new Date(school.suspendedAt) ? latest : null;
    if (!exported && !overrideExport) {
      throw conflict(
        `${school.name} has not been exported since it was suspended. Export it first, or confirm deleting it without an export.`
      );
    }
    const now = new Date();
    const dueAt = new Date(now.getTime() + env.platform.deletionGraceDays * DAY_MS);
    await schoolRepository.update(schoolId, {
      deletionRequestedAt: now,
      deletionDueAt: dueAt,
      deletionRequestedBy: actorLabel(actor),
      deletionExportId: exported?.id ?? null,
      deletionExportOverridden: !exported
    });
    logger.warn({ tenant: school.code, dueAt }, "School deletion confirmed");
    await platformAudit.record({
      actor,
      client,
      action: "school.delete.request",
      school,
      details: {
        dueAt,
        reason: reason ?? null,
        exportId: exported?.id ?? null,
        exportOverridden: !exported,
        ...(!exported && { overrideReason })
      }
    });
    return schoolService.get(schoolId);
  },

  cancel: async (actor, schoolId, client = {}) => {
    const school = await schoolService.findOrFail(schoolId);
    if (!school.deletionDueAt) throw conflict(`${school.name} is not due to be deleted`);
    await schoolRepository.update(schoolId, {
      deletionRequestedAt: null,
      deletionDueAt: null,
      deletionRequestedBy: null,
      deletionExportId: null,
      deletionExportOverridden: false
    });
    await platformAudit.record({
      actor,
      client,
      action: "school.delete.cancel",
      school,
      details: { wasDueAt: school.deletionDueAt }
    });
    return schoolService.get(schoolId);
  },

  /* Step 2 for one school (its registry row, as the registry holds it) -> the tombstone */
  execute: async (record, actor) => {
    await forgetTenantRecord(record.id);
    const databases = await dropTenantDatabases(record);
    const filesRemoved = await storage.removePrefix(`${record.id}/`);
    const tombstone = await tombstoneRepository.replaceSchool(record, {
      id: record.id,
      code: record.code,
      name: record.name,
      schoolCreatedAt: record.createdAt,
      deletionRequestedAt: record.deletionRequestedAt,
      deletionRequestedBy: record.deletionRequestedBy,
      exportId: record.deletionExportId,
      exportOverridden: record.deletionExportOverridden
    });
    await Promise.all([refreshTenantRecord(record.id), invalidateTenant(record.id)]);
    logger.warn({ tenant: record.code, ...databases, filesRemoved }, "School deleted");
    await platformAudit.record({
      actor,
      action: "school.delete",
      school: { id: record.id, code: record.code },
      details: {
        ...databases,
        filesRemoved,
        exportId: record.deletionExportId,
        exportOverridden: record.deletionExportOverridden,
        requestedBy: record.deletionRequestedBy
      }
    });
    return tombstone && tombstoneView(tombstone);
  },

  /* Every school whose deletion date has come (hourly). One failing school is recorded and the
     others still run; it is tried again next time. now: for tests and the CLI.
     -> [{ code, deleted, error? }] */
  runDue: async ({ now = new Date(), actor = { system: "deletion-schedule" } } = {}) => {
    const results = [];
    for (const record of await tombstoneRepository.dueForDeletion(now)) {
      try {
        await deletionService.execute(record, actor);
        results.push({ code: record.code, deleted: true });
      } catch (error) {
        logger.error({ err: error, tenant: record.code }, "School deletion failed; it is retried next hour");
        await platformAudit.recordQuietly({
          actor,
          action: "school.delete",
          outcome: "FAILURE",
          school: { id: record.id, code: record.code },
          details: { error: error.message?.slice(0, 300) }
        });
        results.push({ code: record.code, deleted: false, error: error.message });
      }
    }
    return results;
  },

  tombstones: async () => (await tombstoneRepository.list()).map(tombstoneView)
};
