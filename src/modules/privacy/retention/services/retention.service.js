import { eq } from "drizzle-orm";
import { logger } from "../../../../common/logging/logger.js";
import { counter } from "../../../../common/observability/metrics.js";
import { safeErrorMessage } from "../../../../common/http/errorHandler.middleware.js";
import { privacySettingsService } from "../../settings/index.js";
import { erasureService } from "../../erasure/index.js";
import { CONFIGURABLE_RETENTION_KEYS } from "../../shared/constants/privacy.constants.js";
import { documentTypesKeptFor } from "../../../files/shared/constants/file.constants.js";
import { retentionPurgeRuns } from "../models/purgeRun.schema.js";
import { purgeRepository, removeFilesOf } from "../repositories/purge.repository.js";
import { purgeRunRepository } from "../repositories/purgeRun.repository.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const purged = counter("privacy_retention_purged_total", "Records removed by the retention schedule", ["data_class"]);
const failures = counter("privacy_retention_failures_total", "Retention purges that failed", ["data_class"]);

/* A leaver's optional data: profile fields and behaviour/leave records (one transaction per
   batch), then their photographs. -> students cleared */
const purgeLeavers = async (tenantId, cutoff) => {
  let cleared = 0;
  for (;;) {
    const studentIds = await purgeRepository.leaversDue(tenantId, cutoff);
    if (!studentIds.length) return cleared;
    await purgeRepository.clearLeaverOptionalData(tenantId, studentIds);
    /* Their photographs, medical and other papers (per document type, AUD-067; older photos
       have no type) */
    await removeFilesOf(tenantId, "STUDENT", studentIds, {
      filter: {
        $or: [
          { documentType: { $in: documentTypesKeptFor("leaversOptionalData") } },
          { category: "PHOTO", documentType: { $exists: false } }
        ]
      }
    });
    cleared += studentIds.length;
  }
};

/* Identity documents and address proofs of students who left: needed to verify an admission,
   not for years after (AUD-067). -> files removed */
const purgeLeaverIdentityDocuments = async (tenantId, cutoff) => {
  const types = documentTypesKeptFor("leaverIdentityDocuments");
  const owners = await purgeRepository.ownersWithDocuments(tenantId, types);
  let removed = 0;
  for (let i = 0; i < owners.length; i += 500) {
    const left = await purgeRepository.leftBefore(tenantId, owners.slice(i, i + 500), cutoff);
    removed += await removeFilesOf(tenantId, "STUDENT", left, { filter: { documentType: { $in: types } } });
  }
  return removed;
};

/* Data class -> purge(tenantId, cutoff) -> records removed */
const PURGERS = {
  sessions: purgeRepository.sessions,
  authTokens: purgeRepository.authTokens,
  notifications: purgeRepository.notifications,
  helpdeskTickets: purgeRepository.helpdeskTickets,
  imports: purgeRepository.imports,
  auditLog: purgeRepository.auditLog,
  leaversOptionalData: purgeLeavers,
  leaverIdentityDocuments: purgeLeaverIdentityDocuments,
  consentRecords: purgeRepository.consentRecordsOfLeavers,
  /* By their own retain_until (set from the period when the person was erased) */
  statutoryStudentRecords: tenantId => erasureService.purgeStatutory(tenantId, "ADMISSION_REGISTER"),
  statutoryEmployeeRecords: tenantId => erasureService.purgeStatutory(tenantId, "EMPLOYMENT_RECORD")
};

export const retentionService = {
  /* Runs the schedule for this school (every class, or the ones named): one run record per
     class, with its cutoff and count; a failing class is recorded and the rest still run.
     `now` is for tests only. -> the run records */
  purge: async (ctx, { dataClasses = CONFIGURABLE_RETENTION_KEYS, trigger = "SCHEDULE", now = new Date() } = {}) => {
    const runs = [];
    for (const dataClass of dataClasses) {
      const days = await privacySettingsService.retentionDays(ctx.tenantId, dataClass);
      const cutoff = new Date(now.getTime() - days * DAY_MS);
      const started = Date.now();
      let removed = 0;
      let error = null;
      try {
        removed = await PURGERS[dataClass](ctx.tenantId, cutoff);
      } catch (failure) {
        error = safeErrorMessage(failure, "The purge failed");
        failures.inc({ data_class: dataClass });
        logger.error({ err: failure, tenantId: ctx.tenantId, dataClass }, "Retention purge failed");
      }
      purged.inc({ data_class: dataClass }, removed);
      const durationMs = Date.now() - started;
      logger.info({ tenantId: ctx.tenantId, dataClass, days, cutoff, removed, durationMs }, "Retention purge");
      runs.push(
        await purgeRunRepository.create(ctx.tenantId, {
          dataClass,
          days,
          cutoff,
          removed,
          durationMs,
          error,
          trigger,
          triggeredBy: trigger === "MANUAL" ? ctx.userId : null
        })
      );
    }
    return runs;
  },

  /* The purge history, newest first */
  listRuns: (ctx, { page, limit, dataClass }) =>
    purgeRunRepository.list(ctx.tenantId, {
      page,
      limit,
      conditions: [dataClass && eq(retentionPurgeRuns.dataClass, dataClass)].filter(Boolean)
    })
};
