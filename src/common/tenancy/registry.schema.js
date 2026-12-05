import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid
} from "drizzle-orm/pg-core";

/* The PLATFORM database (DATABASE_URL) holds only this: which schools exist, where their
   data lives, which schools a sign-in email, username or mobile number has an account in,
   and what each school's messages cost (usage, limits, delivery receipts). Every school's records
   are in the school's own PostgreSQL and MongoDB databases (one per school). */
export const platformTenantStatus = pgEnum("platform_tenant_status", ["ACTIVE", "SUSPENDED"]);

export const platformTenants = pgTable(
  "platform_tenants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    status: platformTenantStatus("status").notNull().default("ACTIVE"),
    /* Database names on the shared servers (from the URL templates)... */
    databaseName: text("database_name").notNull(),
    mongoDatabaseName: text("mongo_database_name").notNull(),
    /* ...or a school's own connection strings, encrypted (enc:v1:…), when given */
    databaseUrl: text("database_url"),
    mongoUrl: text("mongo_url"),
    /* Modules switched on for the school (see tenancy/moduleSwitches.js); null: every module */
    enabledModules: text("enabled_modules").array(),
    /* Number of students the school declared when it was onboarded (what it is charged
       for); the students actually enrolled are counted in the school's own database */
    studentCount: integer("student_count"),
    /* Lifecycle (modules/platform/lifecycle, AUD-038). Suspended: nobody in the school can
       sign in or use the API, its jobs wait; the reason is for the platform only */
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    suspensionReason: text("suspension_reason"),
    /* Deletion confirmed: the school's data is removed at deletionDueAt unless cancelled */
    deletionRequestedAt: timestamp("deletion_requested_at", { withTimezone: true }),
    deletionDueAt: timestamp("deletion_due_at", { withTimezone: true }),
    deletionRequestedBy: text("deletion_requested_by"),
    deletionExportId: uuid("deletion_export_id"),
    deletionExportOverridden: boolean("deletion_export_overridden").notNull().default(false),
    /* Codes the school had before a re-code: links and sign-ins naming them still find the
       school, and no other school can take them */
    formerCodes: text("former_codes").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date())
  },
  t => [
    uniqueIndex("platform_tenants_code_uq").on(t.code),
    uniqueIndex("platform_tenants_database_uq").on(t.databaseName)
  ]
);

/* What is left of a deleted school (AUD-038): enough to answer "did school X exist, when was
   it deleted, by whose request, was it exported first", and nothing of its data. Its
   databases, collections, files and registry entry (with its login directory rows) are gone. */
export const platformTenantTombstones = pgTable("platform_tenant_tombstones", {
  /* The school's id as it was */
  id: uuid("id").primaryKey(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  schoolCreatedAt: timestamp("school_created_at", { withTimezone: true }),
  deletionRequestedAt: timestamp("deletion_requested_at", { withTimezone: true }),
  deletionRequestedBy: text("deletion_requested_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  /* The export taken before deletion, or null when the deletion was confirmed without one */
  exportId: uuid("export_id"),
  exportOverridden: boolean("export_overridden").notNull().default(false)
});

/* The login directory: one row per account, so sign-in can find a person's schools from
   their email alone. Only a keyed digest of the email is stored (HMAC-SHA256, see
   tenancy/directory.js), never the address. A copy of what the schools' own databases say:
   it can always be rebuilt from them (npm run directory:rebuild). */
export const platformAccountDirectory = pgTable(
  "platform_account_directory",
  {
    emailDigest: text("email_digest").notNull(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => platformTenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  t => [
    /* A school has one account per email (users_tenant_email_uq in the school database) */
    primaryKey({ columns: [t.emailDigest, t.tenantId] }),
    index("platform_account_directory_user_idx").on(t.tenantId, t.userId)
  ]
);

/* Sign-in by mobile number (AUD-013): which accounts use a number, by keyed digest of its
   E.164 form only (tenancy/directory.js). Several accounts of one school may share a number
   (a parent, and a child given the parent's number): sign-in then asks which account. Only
   family accounts (PARENT, STUDENT) are listed. Rebuilt with the email directory. */
export const platformPhoneDirectory = pgTable(
  "platform_phone_directory",
  {
    phoneDigest: text("phone_digest").notNull(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => platformTenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  t => [
    primaryKey({ columns: [t.phoneDigest, t.tenantId, t.userId] }),
    index("platform_phone_directory_user_idx").on(t.tenantId, t.userId)
  ]
);

/* Messages a school sent per channel and month (AUD-033): counted when a provider accepts
   one, so the platform can see and recharge each school's cost. month: "YYYY-MM" in the
   school's time zone. */
export const platformMessageUsage = pgTable(
  "platform_message_usage",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => platformTenants.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    month: text("month").notNull(),
    count: integer("count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  t => [primaryKey({ columns: [t.tenantId, t.channel, t.month] })]
);

/* A school's monthly limit per channel, set by the platform owner (npm run messaging:limits);
   no row: no limit. Messages past it are refused and the school's administrators told. */
export const platformMessagingLimits = pgTable(
  "platform_messaging_limits",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => platformTenants.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    monthlyCap: integer("monthly_cap").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  t => [primaryKey({ columns: [t.tenantId, t.channel] })]
);

/* A provider's message id -> the school and the record it reports on, so delivery reports
   (webhooks, which name no school) reach the right notification. No phone number or text is
   kept here. Removed after MESSAGE_RECEIPT_RETENTION_DAYS. */
export const platformMessageReceipts = pgTable(
  "platform_message_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: text("provider").notNull(),
    providerMessageId: text("provider_message_id").notNull(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => platformTenants.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    templateKey: text("template_key"),
    /* NOTIFICATION (refId: the notification's id) or OTP (sign-in code) */
    refType: text("ref_type").notNull(),
    refId: text("ref_id"),
    status: text("status").notNull(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  t => [
    uniqueIndex("platform_message_receipts_provider_uq").on(t.provider, t.providerMessageId),
    index("platform_message_receipts_created_idx").on(t.createdAt)
  ]
);
