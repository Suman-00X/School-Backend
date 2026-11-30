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
