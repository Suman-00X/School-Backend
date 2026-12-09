import { index, integer, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/index.js";
import { parents } from "../../../users/parents/models/index.js";
import { students } from "../../../users/students/models/index.js";
import { CONSENT_CHANNELS, CONSENT_PURPOSES, CONSENT_STATUSES } from "../../shared/constants/privacy.constants.js";
import { privacyNotices } from "../../notices/models/notice.schema.js";

export const consentPurpose = pgEnum("consent_purpose", CONSENT_PURPOSES);
export const consentStatus = pgEnum("consent_status", CONSENT_STATUSES);
export const consentChannel = pgEnum("consent_channel", CONSENT_CHANNELS);

/* A parent's consent for a child, for one purpose: given, refused or withdrawn, against which
   notice version, how, and who recorded it. Append-only: a change is a new row; the latest row
   of a purpose is its status, and the rows before it are the evidence. */
export const consentRecords = pgTable(
  "consent_records",
  {
    ...baseColumns(),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id),
    purpose: consentPurpose("purpose").notNull(),
    status: consentStatus("status").notNull(),
    /* The parent or guardian who decided (null: recorded by the office without naming one) */
    givenByParentId: uuid("given_by_parent_id").references(() => parents.id),
    noticeId: uuid("notice_id").references(() => privacyNotices.id),
    noticeVersion: integer("notice_version"),
    channel: consentChannel("channel").notNull(),
    /* A scanned signed form (files: the student's documents) */
    evidenceFileId: text("evidence_file_id"),
    recordedBy: uuid("recorded_by")
      .notNull()
      .references(() => users.id)
  },
  t => [
    index("consent_records_student_idx").on(t.tenantId, t.studentId, t.purpose, t.createdAt),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("consent_records_given_by_parent_idx").on(t.givenByParentId),
    index("consent_records_notice_idx").on(t.noticeId)
  ]
);
