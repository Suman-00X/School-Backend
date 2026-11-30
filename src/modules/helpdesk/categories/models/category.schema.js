import { relations, sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { activeRows, baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/user.schema.js";

/* What a ticket is about (Fees & payments, Transport…): who may raise in it and whether they
   may stay anonymous. A disabled category takes no new tickets but keeps its old ones. */
export const helpdeskCategories = pgTable(
  "helpdesk_categories",
  {
    ...baseColumns(),
    name: text("name").notNull(),
    description: text("description"),
    /* PARENT, STUDENT, TEACHER, STAFF (checked by the validator) */
    raiserGroups: text("raiser_groups")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /* Grievances: the raiser may hide who they are from the handlers */
    allowAnonymous: boolean("allow_anonymous").notNull().default(false),
    /* SLA disabled (D-89): kept, unused. Were NOT NULL: calendar hours to answer and resolve */
    firstResponseHours: integer("first_response_hours"),
    resolutionHours: integer("resolution_hours"),
    sortOrder: integer("sort_order").notNull().default(0),
    isEnabled: boolean("is_enabled").notNull().default(true)
  },
  t => [
    /* Case-insensitive: "Transport" and "transport" are the same category */
    uniqueIndex("helpdesk_categories_tenant_name_uq")
      .on(t.tenantId, sql`lower(${t.name})`)
      .where(activeRows(t)),
    /* SLA disabled (D-89): kept; NULL hours pass it */
    check(
      "helpdesk_categories_hours_chk",
      sql`${t.firstResponseHours} > 0 AND ${t.resolutionHours} >= ${t.firstResponseHours}`
    )
  ]
);

/* The people who work a category's tickets ("category agents" in a typical helpdesk): any employee */
export const helpdeskCategoryHandlers = pgTable(
  "helpdesk_category_handlers",
  {
    ...baseColumns(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => helpdeskCategories.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id)
  },
  t => [
    uniqueIndex("helpdesk_category_handlers_uq").on(t.tenantId, t.categoryId, t.userId).where(activeRows(t)),
    index("helpdesk_category_handlers_user_idx").on(t.tenantId, t.userId)
  ]
);

export const helpdeskCategoriesRelations = relations(helpdeskCategories, ({ many }) => ({
  handlers: many(helpdeskCategoryHandlers)
}));

export const helpdeskCategoryHandlersRelations = relations(helpdeskCategoryHandlers, ({ one }) => ({
  category: one(helpdeskCategories, {
    fields: [helpdeskCategoryHandlers.categoryId],
    references: [helpdeskCategories.id]
  }),
  user: one(users, { fields: [helpdeskCategoryHandlers.userId], references: [users.id] })
}));
