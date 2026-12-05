import { sql } from "drizzle-orm";
import AuditLog from "../../../../common/audit/auditLog.model.js";
import { db } from "../../../../common/database/postgres.js";
import { storage } from "../../../../common/storage/storage.js";
import { Notification } from "../../../communication/notifications/models/notification.model.js";
import { ImportJob } from "../../../administration/imports/models/importJob.model.js";
import { StoredFile } from "../../../files/documents/models/storedFile.model.js";
import { affected, lifecycleTransaction } from "../../shared/utils/lifecycle.util.js";

/* What each data class's purge removes (privacy.constants RETENTION_CLASSES), in the current
   school's databases. Each takes the cutoff (older than this goes) and returns how many
   records it removed. All the deletion SQL of the retention schedule lives here, so the
   schedule can be reviewed in one place (DECISIONS.md AR-C2B-2). */

const BATCH = 200;
const FINISHED_IMPORTS = ["COMPLETED", "FAILED", "CANCELLED"];

/* Bytes and metadata of every file of these owners (filter: only some of them) */
export const removeFilesOf = async (tenantId, ownerType, ownerIds, { filter } = {}) => {
  if (!ownerIds.length) return 0;
  const files = await StoredFile.find(
    {
      tenantId,
      ownerType,
      ownerId: { $in: ownerIds.map(String) },
      ...filter
    },
    { storageKey: 1 }
  ).lean();
  for (const file of files) await storage.remove(file.storageKey).catch(() => {});
  if (files.length) await StoredFile.deleteMany({ _id: { $in: files.map(f => f._id) } });
  return files.length;
};

export const purgeRepository = {
  /* Signed-out (revoked) and expired sessions: their IP address and browser go with them */
  sessions: async (tenantId, cutoff) =>
    affected(
      await db.execute(sql`
        DELETE FROM auth_sessions
        WHERE tenant_id = ${tenantId}
          AND ((revoked_at IS NOT NULL AND revoked_at < ${cutoff}) OR expires_at < ${cutoff})`)
    ),

  /* Invitation and reset links once used or expired */
  authTokens: async (tenantId, cutoff) =>
    affected(
      await db.execute(sql`
        DELETE FROM auth_tokens
        WHERE tenant_id = ${tenantId} AND (used_at < ${cutoff} OR expires_at < ${cutoff})`)
    ),

  /* Notifications read before the cutoff (unread ones stay until read) */
  notifications: async (tenantId, cutoff) =>
    (await Notification.deleteMany({ tenantId, readAt: { $ne: null, $lt: cutoff } })).deletedCount ?? 0,

  /* Closed and withdrawn tickets: timeline, replies, attachments, then the ticket */
  helpdeskTickets: async (tenantId, cutoff) => {
    let removed = 0;
    for (;;) {
      const tickets = (
        await db.execute(sql`
          SELECT id FROM helpdesk_tickets
          WHERE tenant_id = ${tenantId} AND status IN ('CLOSED', 'CANCELLED')
            AND coalesce(closed_at, cancelled_at, updated_at) < ${cutoff}
          LIMIT ${BATCH}`)
      ).rows.map(r => r.id);
      if (!tickets.length) return removed;
      const ids = sql.join(
        tickets.map(id => sql`${id}`),
        sql`, `
      );
      const messages = (
        await db.execute(sql`SELECT id FROM helpdesk_ticket_messages WHERE ticket_id IN (${ids})`)
      ).rows.map(r => r.id);
      await removeFilesOf(tenantId, "HELPDESK_TICKET", tickets);
      await removeFilesOf(tenantId, "HELPDESK_MESSAGE", messages);
      await lifecycleTransaction(async tx => {
        await tx.execute(sql`DELETE FROM helpdesk_ticket_events WHERE ticket_id IN (${ids})`);
        await tx.execute(sql`DELETE FROM helpdesk_ticket_messages WHERE ticket_id IN (${ids})`);
        await tx.execute(sql`DELETE FROM helpdesk_tickets WHERE id IN (${ids})`);
      });
      removed += tickets.length;
    }
  },

  /* Finished imports: the record of the run (the file is deleted when the import finishes) */
  imports: async (tenantId, cutoff) => {
    /* Imports that finished before files and preview rows were discarded at the end (AUD-066):
       whatever their age, the file and the rows go now; the record stays until the cutoff */
    const leftovers = await ImportJob.find(
      {
        tenantId,
        status: { $in: FINISHED_IMPORTS },
        $or: [{ storageKey: { $exists: true } }, { "sampleRows.0": { $exists: true } }]
      },
      { storageKey: 1 }
    ).lean();
    for (const job of leftovers) if (job.storageKey) await storage.remove(job.storageKey).catch(() => {});
    if (leftovers.length)
      await ImportJob.updateMany(
        { _id: { $in: leftovers.map(j => j._id) } },
        { $unset: { storageKey: 1, sampleRows: 1 } }
      );

    const jobs = await ImportJob.find(
      { tenantId, status: { $in: FINISHED_IMPORTS }, finishedAt: { $lt: cutoff } },
      { storageKey: 1 }
    ).lean();
    for (const job of jobs) if (job.storageKey) await storage.remove(job.storageKey).catch(() => {});
    if (!jobs.length) return 0;
    return (await ImportJob.deleteMany({ _id: { $in: jobs.map(j => j._id) } })).deletedCount ?? 0;
  },

  /* Entries past their retainUntil (MongoDB's TTL monitor removes them too, within a minute or
     so); entries written before retainUntil existed go by age */
  auditLog: async (tenantId, cutoff) =>
    (
      await AuditLog.deleteMany({
        tenantId,
        $or: [{ retainUntil: { $lt: new Date() } }, { retainUntil: { $exists: false }, createdAt: { $lt: cutoff } }]
      })
    ).deletedCount ?? 0,

  /* Students with no current enrolment whose last enrolment changed before the cutoff, whose
     optional data has not been cleared yet */
  leaversDue: async (tenantId, cutoff) =>
    (
      await db.execute(sql`
        SELECT st.id FROM students st
        WHERE st.tenant_id = ${tenantId} AND st.optional_data_purged_at IS NULL
          AND EXISTS (SELECT 1 FROM student_enrollments e WHERE e.student_id = st.id)
          AND NOT EXISTS (
            SELECT 1 FROM student_enrollments e WHERE e.student_id = st.id AND e.is_active AND e.status = 'ACTIVE')
          AND (SELECT max(e.updated_at) FROM student_enrollments e WHERE e.student_id = st.id) < ${cutoff}
        LIMIT ${BATCH}`)
    ).rows.map(r => r.id),

  /* Consent records (given, refused, withdrawn) of students with no current enrolment whose
     enrolments last changed before the cutoff (AUD-038) */
  consentRecordsOfLeavers: async (tenantId, cutoff) =>
    affected(
      await db.execute(sql`
        DELETE FROM consent_records c
        WHERE c.tenant_id = ${tenantId} AND c.student_id IN (
          SELECT st.id FROM students st
          WHERE st.tenant_id = ${tenantId}
            AND EXISTS (SELECT 1 FROM student_enrollments e WHERE e.student_id = st.id)
            AND NOT EXISTS (
              SELECT 1 FROM student_enrollments e WHERE e.student_id = st.id AND e.is_active AND e.status = 'ACTIVE')
            AND (SELECT max(e.updated_at) FROM student_enrollments e WHERE e.student_id = st.id) < ${cutoff})`)
    ),

  /* Of these students, the ones with no current enrolment whose enrolments last changed before
     the cutoff */
  leftBefore: async (tenantId, studentIds, cutoff) => {
    if (!studentIds.length) return [];
    const ids = sql.join(
      studentIds.map(id => sql`${id}`),
      sql`, `
    );
    return (
      await db.execute(sql`
        SELECT st.id FROM students st
        WHERE st.tenant_id = ${tenantId} AND st.id IN (${ids})
          AND EXISTS (SELECT 1 FROM student_enrollments e WHERE e.student_id = st.id)
          AND NOT EXISTS (
            SELECT 1 FROM student_enrollments e WHERE e.student_id = st.id AND e.is_active AND e.status = 'ACTIVE')
          AND (SELECT max(e.updated_at) FROM student_enrollments e WHERE e.student_id = st.id) < ${cutoff}`)
    ).rows.map(r => r.id);
  },

  /* Students who have files of these document types (ids, as stored) */
  ownersWithDocuments: async (tenantId, documentTypes) =>
    (
      await StoredFile.distinct("ownerId", { tenantId, ownerType: "STUDENT", documentType: { $in: documentTypes } })
    ).map(String),

  /* A leaver's optional data: profile notes, behaviour records, leave requests and diary notes
     (statutory records, marks, attendance, fees and certificates stay) */
  clearLeaverOptionalData: (tenantId, studentIds) => {
    const ids = sql.join(
      studentIds.map(id => sql`${id}`),
      sql`, `
    );
    return lifecycleTransaction(async tx => {
      await tx.execute(sql`
        DELETE FROM behaviour_notes WHERE remark_id IN (SELECT id FROM behaviour_remarks WHERE student_id IN (${ids}))`);
      await tx.execute(sql`DELETE FROM behaviour_follow_ups WHERE student_id IN (${ids})`);
      await tx.execute(sql`DELETE FROM behaviour_remarks WHERE student_id IN (${ids})`);
      await tx.execute(sql`DELETE FROM student_leave_requests WHERE student_id IN (${ids})`);
      await tx.execute(sql`UPDATE diary_signatures SET parent_note = NULL WHERE student_id IN (${ids})`);
      await tx.execute(sql`
        UPDATE students SET blood_group = NULL, mother_tongue = NULL, description = NULL,
               optional_data_purged_at = now(), updated_at = now()
        WHERE tenant_id = ${tenantId} AND id IN (${ids})`);
    });
  }
};
