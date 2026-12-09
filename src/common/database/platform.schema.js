import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/* Platform tables used by the framework itself (not by any one module) */

/* One row per school. Every module table carries tenant_id -> tenants.id */
export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  code: text("code").notNull().unique(),
  address: text("address"),
  contactEmail: text("contact_email"),
  contactPhone: text("contact_phone"),
  description: text("description"),
  /* IANA time zone: decides "today" for attendance, due dates, schedules */
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  /* ISO 4217 currency for fees and payroll */
  currency: text("currency").notNull().default("INR"),
  country: text("country").notNull().default("IN"),
  /* How times and amounts read (D-90): "12_HOUR" (2:30 PM) or "24_HOUR" (14:30); "INDIAN"
     (₹1,74,840.64) or "INTERNATIONAL" (₹174,840.64) grouping. New schools get their
     country's (format.util.js defaultTimeFormat, defaultNumberGrouping). */
  timeFormat: text("time_format").notNull().default("12_HOUR"),
  numberGrouping: text("number_grouping").notNull().default("INDIAN"),
  logoKey: text("logo_key"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date())
});

/* Per-tenant counters behind generated codes (see sequences/) */
export const serialCounters = pgTable(
  "serial_counters",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    scope: text("scope").notNull(),
    seq: integer("seq").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date())
  },
  t => [primaryKey({ columns: [t.tenantId, t.scope] })]
);

/* Idempotency-Key of a write (see http/idempotency.js): the key a client sent with a request,
   per school, user and operation, with a fingerprint of the request and what it produced
   (resource_id, written in the same transaction as the write) and the response sent. A
   repeat of the request with the same key gets that response instead of a second write.
   Expired keys may be used again (and are purged daily). */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userId: uuid("user_id").notNull(),
    /* The operation, e.g. finance.payments.recordOffline */
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    /* SHA-256 of the request's parameters and body */
    fingerprint: text("fingerprint").notNull(),
    resourceId: uuid("resource_id"),
    responseStatus: integer("response_status"),
    responseBody: jsonb("response_body"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull()
  },
  t => [
    uniqueIndex("idempotency_keys_uq").on(t.tenantId, t.userId, t.scope, t.key),
    index("idempotency_keys_expires_idx").on(t.expiresAt)
  ]
);

/* Transactional outbox of background jobs (see jobs/outbox.js). A job queued by a request is
   first written here, in the same transaction as the change that caused it, and handed to the
   queue after the commit; a row the queue did not take (Redis down, the process stopped) is
   handed over later by the relay. sent_at: taken by the queue. Sent rows are purged after a week. */
export const jobOutbox = pgTable(
  "job_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    jobName: text("job_name").notNull(),
    payload: jsonb("payload").notNull(),
    /* A delayed job: when it should run */
    runAt: timestamp("run_at", { withTimezone: true }),
    /* The queue's job id (de-duplication); outbox-<id> when the caller gave none */
    jobId: text("job_id"),
    attempts: integer("attempts").notNull().default(0),
    /* Not before this time: the writer's own hand-over first, then the relay's back-off */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  t => [
    index("job_outbox_due_idx")
      .on(t.nextAttemptAt)
      .where(sql`${t.sentAt} is null`),
    index("job_outbox_sent_idx")
      .on(t.sentAt)
      .where(sql`${t.sentAt} is not null`)
  ]
);
