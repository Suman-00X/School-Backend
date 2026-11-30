import { relations, sql } from "drizzle-orm";
import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { activeRows, baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/user.schema.js";
import { helpdeskCategories } from "../../categories/models/category.schema.js";

/* The helpdesk's knowledge base ("articles" in a typical helpdesk): a question and its answer, for an
   audience of raiser groups, optionally filed under a ticket category. Raisers read the
   published ones for their group, and see matching ones before raising a ticket. The answer
   is plain text (blank lines between paragraphs), shown as written. */
export const helpdeskFaqs = pgTable(
  "helpdesk_faqs",
  {
    ...baseColumns(),
    question: text("question").notNull(),
    answer: text("answer").notNull(),
    categoryId: uuid("category_id").references(() => helpdeskCategories.id),
    /* PARENT, STUDENT, TEACHER, STAFF (checked by the validator) */
    audience: text("audience")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /* Drafts are seen by helpdesk managers only */
    isPublished: boolean("is_published").notNull().default(false),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    sortOrder: integer("sort_order").notNull().default(0),
    /* null: a starting FAQ the school was given */
    createdBy: uuid("created_by").references(() => users.id),
    updatedBy: uuid("updated_by").references(() => users.id)
  },
  t => [
    uniqueIndex("helpdesk_faqs_tenant_question_uq")
      .on(t.tenantId, sql`lower(${t.question})`)
      .where(activeRows(t)),
    index("helpdesk_faqs_category_idx").on(t.tenantId, t.categoryId)
  ]
);

/* "Was this helpful?": one vote per person per FAQ (a new vote replaces theirs) */
export const helpdeskFaqVotes = pgTable(
  "helpdesk_faq_votes",
  {
    ...baseColumns(),
    faqId: uuid("faq_id")
      .notNull()
      .references(() => helpdeskFaqs.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    helpful: boolean("helpful").notNull()
  },
  t => [uniqueIndex("helpdesk_faq_votes_uq").on(t.tenantId, t.faqId, t.userId).where(activeRows(t))]
);

export const helpdeskFaqsRelations = relations(helpdeskFaqs, ({ one }) => ({
  category: one(helpdeskCategories, { fields: [helpdeskFaqs.categoryId], references: [helpdeskCategories.id] }),
  updater: one(users, { fields: [helpdeskFaqs.updatedBy], references: [users.id], relationName: "helpdeskFaqUpdater" })
}));
