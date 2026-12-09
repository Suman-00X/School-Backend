import { date, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/index.js";
import {
  ERASURE_REASONS,
  ERASURE_STATUSES,
  ERASURE_SUBJECT_TYPES,
  STATUTORY_RECORD_KINDS
} from "../../shared/constants/privacy.constants.js";

export const erasureSubjectType = pgEnum("erasure_subject_type", ERASURE_SUBJECT_TYPES);
export const erasureReason = pgEnum("erasure_reason", ERASURE_REASONS);
export const erasureStatus = pgEnum("erasure_status", ERASURE_STATUSES);
export const statutoryRecordKind = pgEnum("statutory_record_kind", STATUTORY_RECORD_KINDS);

/* What a school must keep of an erased person (an admission register entry, a service record),
   as encrypted JSON (common/crypto field encryption), until retain_until; administrators only.
   subject_code (student or employee code) is how the office finds it again. */
export const statutoryRecords = pgTable(
  "statutory_records",
  {
    ...baseColumns(),
    kind: statutoryRecordKind("kind").notNull(),
    subjectType: erasureSubjectType("subject_type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    subjectCode: text("subject_code").notNull(),
    payload: text("payload").notNull(),
    retainUntil: date("retain_until").notNull(),
    createdBy: uuid("created_by").references(() => users.id)
  },
  t => [
    index("statutory_records_subject_idx").on(t.tenantId, t.subjectId),
    index("statutory_records_retain_idx").on(t.tenantId, t.retainUntil)
  ]
);

/* The record that a person was erased: who did it, why, and how many records each store lost.
   Holds no erased value (ids and the person's code only). PARTIAL: the database part was done
   and a later step (files, MongoDB) failed; running the erasure again finishes it. */
export const privacyErasures = pgTable(
  "privacy_erasures",
  {
    ...baseColumns(),
    subjectType: erasureSubjectType("subject_type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    subjectUserId: uuid("subject_user_id").notNull(),
    subjectCode: text("subject_code").notNull(),
    reason: erasureReason("reason").notNull(),
    /* A reference such as the request's ticket number (not a description of the person) */
    reference: text("reference"),
    status: erasureStatus("status").notNull(),
    counts: jsonb("counts")
      .notNull()
      .default(sql`'{}'::jsonb`),
    failedSteps: text("failed_steps")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /* The erasure of a student that also erased this parent */
    viaErasureId: uuid("via_erasure_id"),
    statutoryRecordId: uuid("statutory_record_id").references(() => statutoryRecords.id, { onDelete: "set null" }),
    performedBy: uuid("performed_by")
      .notNull()
      .references(() => users.id),
    completedAt: timestamp("completed_at", { withTimezone: true })
  },
  t => [
    index("privacy_erasures_subject_idx").on(t.tenantId, t.subjectId),
    index("privacy_erasures_created_idx").on(t.tenantId, t.createdAt),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("privacy_erasures_statutory_record_idx").on(t.statutoryRecordId)
  ]
);
