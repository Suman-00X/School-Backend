import mongoose from "mongoose";
import { findPermission } from "../auth/catalogue.js";
import { tenantModel } from "../database/mongo.js";
import { logger } from "../logging/logger.js";

/* "hostel.allocations.manage" -> "hostel"; without a permission, "/api/v1/hostel/…" -> "hostel" */
export const auditModuleOf = (permission, path) =>
  permission?.split(".")[0] || /^\/api\/v1\/([^/?#]+)/.exec(path ?? "")?.[1];

/* How long an entry is kept when no school setting says otherwise (2 years: at least the one
   year the DPDP Rules expect of logs; confirm with counsel). A school's own period comes from
   the resolver the privacy module registers at start-up (the framework never imports module
   code), read when the entry is written. */
export const AUDIT_RETENTION_DEFAULT_DAYS = 730;
const DAY_MS = 24 * 60 * 60 * 1000;
let retentionResolver = null;

export const registerAuditRetention = fn => {
  retentionResolver = fn;
};

/* Days to keep an entry of this school (a failed lookup falls back to the default) */
export const auditRetentionDays = async tenantId => {
  if (!retentionResolver) return AUDIT_RETENTION_DEFAULT_DAYS;
  try {
    return (await retentionResolver(tenantId)) ?? AUDIT_RETENTION_DEFAULT_DAYS;
  } catch (error) {
    logger.warn({ err: error, tenantId }, "Audit retention lookup failed; using the default");
    return AUDIT_RETENTION_DEFAULT_DAYS;
  }
};

export const retainUntilFor = (createdAt, days) => new Date(new Date(createdAt).getTime() + days * DAY_MS);

/* Append-only trail of every successful write. IDs reference PostgreSQL rows (UUIDs).
   Entries expire at retainUntil (TTL index); erasing a person redacts the entries about them
   (privacy module). */
const auditLogSchema = new mongoose.Schema(
  {
    tenantId: { type: String, required: true },
    userId: { type: String, required: true },
    role: { type: String },
    /* Who did it, as they were at the time (the log reads the same after a rename or role change) */
    actor: {
      type: new mongoose.Schema({ name: { type: String }, role: { type: String } }, { _id: false }),
      default: undefined
    },

    /* Permission used, e.g. "academics.classes.create" */
    permission: { type: String },
    /* Its module ("academics"), and its catalogue label ("Create classes") */
    module: { type: String },
    action: { type: String },
    /* The response's message, written for people: "Book issued to Asha Rao. Due 2026-11-02" */
    summary: { type: String },
    entityId: { type: String },
    /* A recorded read (no write): EXPORT, DOWNLOAD_LINK or SENSITIVE_READ (AR-C2A-5); its
       payload holds the request's filters and counts, never the data read */
    access: { type: String },

    method: { type: String },
    path: { type: String },
    statusCode: { type: Number },

    /* The request body as minimised by common/audit/redact.js: every field name, values only
       where they say nothing personal. Entries written before that carry no payloadPolicy
       until scripts/redact-audit-payloads.js has run. */
    payload: { type: Object },
    payloadPolicy: { type: String },
    ipAddress: { type: String },
    /* Removed by MongoDB's TTL monitor after this time (and by the nightly retention purge) */
    retainUntil: { type: Date },
    /* Set when the entry was redacted because the person it concerns was erased */
    redactedAt: { type: Date }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

/* Module and action follow from the permission, whoever writes the entry */
auditLogSchema.pre("validate", async function deriveFromPermission() {
  this.module ??= auditModuleOf(this.permission, this.path);
  this.action ??= this.permission ? findPermission(this.permission)?.label : undefined;
  this.retainUntil ??= retainUntilFor(this.createdAt ?? new Date(), await auditRetentionDays(this.tenantId));
});

/* History of one record */
auditLogSchema.index({ tenantId: 1, entityId: 1, createdAt: -1 });

/* Activity of one user */
auditLogSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });

/* Everything done through one permission */
auditLogSchema.index({ tenantId: 1, permission: 1, createdAt: -1 });

/* A module's activity log */
auditLogSchema.index({ tenantId: 1, module: 1, createdAt: -1 });

/* Retention: MongoDB removes an entry once retainUntil has passed */
auditLogSchema.index({ retainUntil: 1 }, { expireAfterSeconds: 0 });

export default tenantModel("AuditLog", auditLogSchema);
