import { sql } from "drizzle-orm";
import { check, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { activeRows, baseColumns } from "../../../../common/database/columns.js";
import { CATEGORY_POLARITIES, MAX_POINTS } from "../constants/behaviourRemark.constants.js";

export const behaviourCategoryPolarity = pgEnum("behaviour_category_polarity", CATEGORY_POLARITIES);

/* The school's own list of what remarks are about (Punctuality, Kindness…). The principal
   or an admin edits it; a category in use is deactivated (kept for old entries), not removed. */
export const behaviourCategories = pgTable(
  "behaviour_categories",
  {
    ...baseColumns(),
    /* The starting categories' stable key (DISCIPLINE…); null for the school's own */
    key: text("key"),
    label: text("label").notNull(),
    description: text("description"),
    polarity: behaviourCategoryPolarity("polarity").notNull().default("NEUTRAL"),
    /* Earned (appreciation) or lost (concern, incident) when the teacher gives no points */
    defaultPoints: integer("default_points").notNull().default(0),
    sortOrder: integer("sort_order").notNull().default(0),
    /* No longer offered for new entries; old entries keep it */
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true })
  },
  t => [
    uniqueIndex("behaviour_categories_label_uq")
      .on(t.tenantId, sql`lower(${t.label})`)
      .where(activeRows(t)),
    uniqueIndex("behaviour_categories_key_uq").on(t.tenantId, t.key),
    index("behaviour_categories_order_idx").on(t.tenantId, t.sortOrder),
    check("behaviour_categories_points_chk", sql`${t.defaultPoints} BETWEEN 0 AND ${sql.raw(String(MAX_POINTS))}`)
  ]
);
