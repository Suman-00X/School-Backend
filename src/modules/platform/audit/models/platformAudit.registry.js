import { index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/* In the PLATFORM database: every sign-in to the admin console (success and failure) and every
   platform action (schools created, suspended, resumed, entered, exported, deleted, re-coded;
   administrators re-invited; system admins changed), with who, which school, from where and
   when (AUD-037).

   Append-only: a trigger refuses UPDATE, DELETE and TRUNCATE for every role, the application's
   included (migration 0004). No foreign keys: an entry outlives the school and the admin it
   names, so the school's code and the actor's email are copied in. */
export const platformAuditOutcome = pgEnum("platform_audit_outcome", ["SUCCESS", "FAILURE"]);
export const platformAuditActorType = pgEnum("platform_audit_actor_type", [
  "SYSTEM_ADMIN",
  "CLI",
  "SYSTEM",
  "ANONYMOUS"
]);

export const platformAuditLog = pgTable(
  "platform_audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    /* "auth.login", "school.suspend", "school.export.download"… (platformAudit.constants.js) */
    action: text("action").notNull(),
    outcome: platformAuditOutcome("outcome").notNull().default("SUCCESS"),
    actorType: platformAuditActorType("actor_type").notNull(),
    systemAdminId: uuid("system_admin_id"),
    /* The admin's email, "user@host" for the CLI, the job's name for the system */
    actorLabel: text("actor_label"),
    tenantId: uuid("tenant_id"),
    schoolCode: text("school_code"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    /* What changed: statuses, codes, counts, reasons given by the operator (never secrets,
       passwords, links or personal data of school users) */
    details: jsonb("details").notNull().default({})
  },
  t => [
    index("platform_audit_log_occurred_idx").on(t.occurredAt),
    index("platform_audit_log_tenant_idx").on(t.tenantId, t.occurredAt),
    index("platform_audit_log_admin_idx").on(t.systemAdminId, t.occurredAt),
    index("platform_audit_log_action_idx").on(t.action, t.occurredAt)
  ]
);
