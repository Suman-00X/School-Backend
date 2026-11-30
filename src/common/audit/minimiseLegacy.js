import AuditLog, { auditRetentionDays, retainUntilFor } from "./auditLog.model.js";
import { PAYLOAD_POLICY, minimiseAuditPayload } from "./redact.js";

const BATCH = 500;

/* Entries written before the audit trail stopped copying request bodies have no payloadPolicy.
   In the current school's database: gives each one the payload the trail writes today (field
   names, non-personal values: redact.js) and a retainUntil (its creation + the school's audit
   retention). Idempotent. -> { pending, minimised, days } (dryRun: counts only).
   Used by scripts/redact-audit-payloads.js (every school, once after the change). */
export const minimiseLegacyAuditEntries = async (tenantId, { dryRun = false } = {}) => {
  const days = await auditRetentionDays(tenantId);
  const pending = { payloadPolicy: { $exists: false } };
  const total = await AuditLog.countDocuments(pending);
  if (dryRun) return { pending: total, minimised: 0, days };
  let minimised = 0;
  for (;;) {
    const batch = await AuditLog.find(pending, { payload: 1, createdAt: 1, retainUntil: 1 }).limit(BATCH).lean();
    if (!batch.length) break;
    await AuditLog.collection.bulkWrite(
      batch.map(entry => ({
        updateOne: {
          filter: { _id: entry._id },
          update: {
            $set: {
              payloadPolicy: PAYLOAD_POLICY,
              retainUntil: entry.retainUntil ?? retainUntilFor(entry.createdAt ?? new Date(), days),
              ...(entry.payload !== undefined && { payload: minimiseAuditPayload(entry.payload) })
            }
          }
        }
      })),
      { ordered: false }
    );
    minimised += batch.length;
  }
  return { pending: total, minimised, days };
};
