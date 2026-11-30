import { relations, sql } from "drizzle-orm";
import { boolean, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/user.schema.js";
import { NOTICE_STATUSES } from "../../shared/constants/privacy.constants.js";

export const privacyNoticeStatus = pgEnum("privacy_notice_status", NOTICE_STATUSES);

/* The school's privacy notice, versioned. A draft is edited; publishing gives it the next
   version and freezes it; the latest published version is the notice in force, and everyone
   who signs in acknowledges it once. */
export const privacyNotices = pgTable(
  "privacy_notices",
  {
    ...baseColumns(),
    status: privacyNoticeStatus("status").notNull().default("DRAFT"),
    /* Given when published: 1, 2, 3… */
    version: integer("version"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /* Started from the product's template (shown as "to be reviewed by the school") */
    fromTemplate: boolean("from_template").notNull().default(false),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by").references(() => users.id),
    createdBy: uuid("created_by").references(() => users.id),
    updatedBy: uuid("updated_by").references(() => users.id)
  },
  t => [
    uniqueIndex("privacy_notices_version_uq")
      .on(t.tenantId, t.version)
      .where(sql`${t.version} IS NOT NULL`),
    index("privacy_notices_status_idx").on(t.tenantId, t.status)
  ]
);

/* Who acknowledged which version, when (once per person per version) */
export const privacyNoticeAcknowledgements = pgTable(
  "privacy_notice_acknowledgements",
  {
    ...baseColumns(),
    noticeId: uuid("notice_id")
      .notNull()
      .references(() => privacyNotices.id),
    version: integer("version").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id)
  },
  t => [
    uniqueIndex("privacy_notice_ack_uq").on(t.noticeId, t.userId),
    index("privacy_notice_ack_user_idx").on(t.tenantId, t.userId)
  ]
);

export const privacyNoticeAcknowledgementsRelations = relations(privacyNoticeAcknowledgements, ({ one }) => ({
  notice: one(privacyNotices, { fields: [privacyNoticeAcknowledgements.noticeId], references: [privacyNotices.id] })
}));
