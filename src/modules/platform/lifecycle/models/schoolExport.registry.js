import { bigint, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/* In the PLATFORM database: archives of one school's data (AUD-038), made by a background job:
   every PostgreSQL table as CSV, every MongoDB collection as JSON lines, the uploaded files with
   a manifest. The archive is kept in object storage under platform-exports/ (not the school's
   own prefix, so it survives the school's deletion) until expiresAt, and is downloaded through a
   link that lasts minutes. No foreign key to the school: the record outlives it. */
export const schoolExportStatus = pgEnum("school_export_status", ["QUEUED", "RUNNING", "READY", "FAILED", "EXPIRED"]);

export const schoolExports = pgTable(
  "platform_school_exports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    schoolCode: text("school_code").notNull(),
    status: schoolExportStatus("status").notNull().default("QUEUED"),
    requestedBy: text("requested_by"),
    storageKey: text("storage_key"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    sha256: text("sha256"),
    /* What it holds: { tables, rows, collections, documents, files, fileBytes } */
    contents: jsonb("contents"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true })
  },
  t => [index("platform_school_exports_tenant_idx").on(t.tenantId, t.createdAt)]
);
