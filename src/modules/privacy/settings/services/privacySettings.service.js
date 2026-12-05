import AuditLog from "../../../../common/audit/auditLog.model.js";
import { sql } from "drizzle-orm";
import { db, transaction } from "../../../../common/database/postgres.js";
import {
  RETENTION_CLASSES,
  RETENTION_CLASS_KEYS,
  STATUTORY_RETENTION,
  DEFAULT_RESPONSE_DAYS
} from "../../shared/constants/privacy.constants.js";
import { privacySettingsRepository } from "../repositories/privacySettings.repository.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_MS = 60 * 1000;

/* Settings are read on every audited write (the audit retention): cached per school briefly,
   dropped on change */
const cache = new Map();

const load = async tenantId => {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.row;
  const row = await privacySettingsRepository.findOne(tenantId);
  cache.set(tenantId, { row, at: Date.now() });
  return row;
};

const daysOf = (row, key) => row?.retention?.[key] ?? RETENTION_CLASSES[key].defaultDays;

/* The schedule as the school has it: every class, its days, default and bounds */
const scheduleOf = row =>
  RETENTION_CLASS_KEYS.map(key => {
    const { label, description, defaultDays, min = null, max = null, fixed = false } = RETENTION_CLASSES[key];
    return {
      key,
      label,
      description,
      days: daysOf(row, key),
      defaultDays,
      min,
      max,
      configurable: !fixed,
      changed: !fixed && row?.retention?.[key] !== undefined && row?.retention?.[key] !== null
    };
  });

const optionsOf = row => ({
  governmentExportRequiresConsent: row?.governmentExportRequiresConsent ?? false,
  requireAdmissionConsent: row?.requireAdmissionConsent ?? false,
  studentLoginNeedsConsent: row?.studentLoginNeedsConsent ?? false
});

/* The grievance officer as the portal shows it */
const contactOf = row => ({
  name: row?.grievanceOfficerName ?? null,
  designation: row?.grievanceOfficerDesignation ?? null,
  email: row?.grievanceOfficerEmail ?? null,
  phone: row?.grievanceOfficerPhone ?? null,
  responseDays: row?.grievanceResponseDays ?? DEFAULT_RESPONSE_DAYS
});
const CONTACT_COLUMNS = {
  name: "grievanceOfficerName",
  designation: "grievanceOfficerDesignation",
  email: "grievanceOfficerEmail",
  phone: "grievanceOfficerPhone",
  responseDays: "grievanceResponseDays"
};

const view = row => ({
  ...optionsOf(row),
  grievanceOfficer: contactOf(row),
  retention: scheduleOf(row),
  updatedAt: row?.updatedAt ?? null,
  updatedBy: row?.updatedBy ?? null
});

export const privacySettingsService = {
  get: async ctx => view(await load(ctx.tenantId)),

  /* { retention: { <class>: days | null }, options }: null returns a class to its default */
  update: async (ctx, { retention, grievanceOfficer, ...rest }) => {
    const options = { ...rest };
    for (const [key, column] of Object.entries(CONTACT_COLUMNS)) {
      const value = grievanceOfficer?.[key];
      if (value !== undefined) options[column] = value === "" ? null : value;
    }
    const before = await privacySettingsRepository.findOne(ctx.tenantId);
    const merged = { ...(before?.retention ?? {}) };
    for (const [key, days] of Object.entries(retention ?? {})) {
      if (days === null) delete merged[key];
      else if (days !== undefined) merged[key] = days;
    }
    const row = await transaction(async tx =>
      before
        ? privacySettingsRepository.update(
            ctx.tenantId,
            before.id,
            { ...options, retention: merged, updatedBy: ctx.userId },
            { dbc: tx }
          )
        : privacySettingsRepository.create(
            ctx.tenantId,
            { ...options, retention: merged, updatedBy: ctx.userId },
            { dbc: tx }
          )
    );
    cache.delete(ctx.tenantId);

    /* A new audit retention applies to the entries already written too */
    if (daysOf(before, "auditLog") !== daysOf(row, "auditLog")) {
      /* An update pipeline: the driver's collection (Mongoose refuses arrays as updates) */
      await AuditLog.collection.updateMany({ tenantId: ctx.tenantId }, [
        { $set: { retainUntil: { $add: [{ $ifNull: ["$createdAt", "$$NOW"] }, daysOf(row, "auditLog") * DAY_MS] } } }
      ]);
    }
    /* ...and a new statutory period to the records kept already */
    for (const [kind, key] of Object.entries(STATUTORY_RETENTION)) {
      if (daysOf(before, key) === daysOf(row, key)) continue;
      await db.execute(sql`
        UPDATE statutory_records SET retain_until = (created_at + make_interval(days => ${daysOf(row, key)}))::date,
               updated_at = now()
        WHERE tenant_id = ${ctx.tenantId} AND kind = ${kind}`);
    }
    return view(row);
  },

  /* For the portal: the grievance officer and the response time */
  contact: async tenantId => contactOf(await load(tenantId)),

  /* For other modules: the school's privacy options (consent rules) */
  options: async tenantId => optionsOf(await load(tenantId)),

  /* For the retention purge and the audit trail: days to keep a class of data in a school */
  retentionDays: async (tenantId, key) => daysOf(await load(tenantId), key)
};
