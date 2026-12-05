import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import env from "../../../../common/config/env.config.js";
import { writeTarGz } from "../../../../common/export/tarball.js";
import { safeErrorMessage } from "../../../../common/http/errorHandler.middleware.js";
import { conflict, notFound } from "../../../../common/http/errors.js";
import { enqueue } from "../../../../common/jobs/queue.js";
import { logger } from "../../../../common/logging/logger.js";
import { storage } from "../../../../common/storage/storage.js";
import { tenantRecord } from "../../../../common/tenancy/context.js";
import { platformAudit } from "../../audit/index.js";
import { schoolService } from "../../schools/index.js";
import { schoolExportRepository } from "../repositories/schoolExport.repository.js";
import { actorLabel } from "../utils/actor.util.js";
import { buildSchoolArchive } from "../utils/schoolArchive.util.js";

/* Export a school's data (AUD-038): a background job writes one .tar.gz (PostgreSQL tables as
   CSV, MongoDB collections as JSON lines, the uploaded files and a manifest; see
   schoolArchive.util.js) to object storage under platform-exports/. It is downloaded through
   a link that lasts PLATFORM_EXPORT_LINK_MINUTES, issued to a system admin and audited, and
   removed after PLATFORM_EXPORT_RETENTION_DAYS. Works for a suspended school (the usual case:
   a school that is leaving). */

export const EXPORT_JOB = "platform.schools.export";
const DAY_MS = 86_400_000;

const view = row => ({
  id: row.id,
  schoolId: row.tenantId,
  schoolCode: row.schoolCode,
  status: row.status,
  requestedBy: row.requestedBy,
  sizeBytes: row.sizeBytes ?? null,
  sha256: row.sha256 ?? null,
  contents: row.contents ?? null,
  error: row.error ?? null,
  createdAt: row.createdAt,
  startedAt: row.startedAt ?? null,
  finishedAt: row.finishedAt ?? null,
  expiresAt: row.expiresAt ?? null
});

const sha256Of = async file => {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

export const exportService = {
  /* queue: false for the CLI, which runs the job itself (run) */
  request: async (actor, schoolId, client = {}, { queue = true } = {}) => {
    const school = await schoolService.findOrFail(schoolId);
    if (await schoolExportRepository.findInProgress(schoolId)) {
      throw conflict(`An export of ${school.name} is already being made`);
    }
    const row = await schoolExportRepository.create({
      tenantId: school.id,
      schoolCode: school.code,
      requestedBy: actorLabel(actor)
    });
    /* schoolId, not tenantId: the job is the platform's, and runs while the school is suspended */
    if (queue) await enqueue(EXPORT_JOB, { exportId: row.id, schoolId: school.id });
    await platformAudit.record({
      actor,
      client,
      action: "school.export.request",
      school,
      details: { exportId: row.id }
    });
    return view(row);
  },

  list: async schoolId => {
    await schoolService.findOrFail(schoolId);
    return (await schoolExportRepository.listForSchool(schoolId)).map(view);
  },

  get: async (schoolId, exportId) => {
    const row = await schoolExportRepository.findById(exportId);
    if (!row || row.tenantId !== schoolId) throw notFound("Export");
    return view(row);
  },

  /* A download link that lasts minutes -> { url, expiresAt, fileName } */
  downloadLink: async (actor, schoolId, exportId, client = {}) => {
    const row = await schoolExportRepository.findById(exportId);
    if (!row || row.tenantId !== schoolId) throw notFound("Export");
    if (row.status !== "READY") throw conflict(`This export is ${row.status.toLowerCase()}, not ready to download`);
    const minutes = env.platform.exportLinkMinutes;
    const fileName = `${row.schoolCode}-export-${new Date(row.createdAt).toISOString().slice(0, 10)}.tar.gz`;
    const url = await storage.signedUrl(row.storageKey, {
      fileName,
      contentType: "application/gzip",
      expiresInSeconds: minutes * 60
    });
    await platformAudit.record({
      actor,
      client,
      action: "school.export.download",
      school: { id: row.tenantId, code: row.schoolCode },
      details: { exportId: row.id, linkMinutes: minutes }
    });
    return { url, fileName, expiresAt: new Date(Date.now() + minutes * 60_000) };
  },

  /* Job body: build, archive, upload */
  run: async ({ exportId }) => {
    const row = await schoolExportRepository.findById(exportId);
    if (!row || !["QUEUED", "RUNNING"].includes(row.status)) return;
    const record = await tenantRecord(row.tenantId);
    const school = { id: row.tenantId, code: row.schoolCode };
    if (!record) {
      await schoolExportRepository.update(exportId, { status: "FAILED", error: "The school no longer exists" });
      return;
    }
    await schoolExportRepository.update(exportId, { status: "RUNNING", startedAt: new Date() });
    const work = await fs.promises.mkdtemp(path.join(os.tmpdir(), "school-export-"));
    try {
      const folder = path.join(work, record.code);
      await fs.promises.mkdir(folder);
      const { contents } = await buildSchoolArchive(record, folder);
      const archive = path.join(work, "export.tar.gz");
      await writeTarGz(folder, archive);
      const [{ size }, sha256] = await Promise.all([fs.promises.stat(archive), sha256Of(archive)]);
      const storageKey = `platform-exports/${exportId}.tar.gz`;
      await storage.putFile(storageKey, archive, { contentType: "application/gzip" });
      const finishedAt = new Date();
      await schoolExportRepository.update(exportId, {
        status: "READY",
        storageKey,
        sizeBytes: size,
        sha256,
        contents,
        finishedAt,
        expiresAt: new Date(finishedAt.getTime() + env.platform.exportRetentionDays * DAY_MS)
      });
      logger.info({ tenant: record.code, exportId, sizeBytes: size, ...contents }, "School exported");
      await platformAudit.record({
        actor: { system: "export-job" },
        action: "school.export.ready",
        school,
        details: { exportId, sizeBytes: size, sha256, contents }
      });
    } catch (error) {
      logger.error({ err: error, tenant: record.code, exportId }, "School export failed");
      await schoolExportRepository.update(exportId, {
        status: "FAILED",
        error: safeErrorMessage(error, "The export failed"),
        finishedAt: new Date()
      });
      await platformAudit.recordQuietly({
        actor: { system: "export-job" },
        action: "school.export.ready",
        outcome: "FAILURE",
        school,
        details: { exportId }
      });
    } finally {
      await fs.promises.rm(work, { recursive: true, force: true });
    }
  },

  /* Daily: archives past their date are removed from storage -> how many */
  expire: async ({ now = new Date() } = {}) => {
    const due = await schoolExportRepository.expiredBefore(now);
    for (const row of due) {
      if (row.storageKey) await storage.remove(row.storageKey);
      await schoolExportRepository.update(row.id, { status: "EXPIRED", storageKey: null });
      await platformAudit.record({
        actor: { system: "export-expiry" },
        action: "school.export.expire",
        school: { id: row.tenantId, code: row.schoolCode },
        details: { exportId: row.id }
      });
    }
    return due.length;
  }
};
