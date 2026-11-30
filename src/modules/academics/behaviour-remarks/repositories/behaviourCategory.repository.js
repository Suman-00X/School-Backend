import { asc, max } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { behaviourCategories as c } from "../models/behaviourCategory.schema.js";

export const behaviourCategoryRepository = {
  ...createRepository({ table: c, queryKey: "behaviourCategories", orderBy: [asc(c.sortOrder), asc(c.label)] }),

  /* The starting categories the school has never had (their keys stay taken, so a removed
     one is not brought back; safe under concurrency) */
  insertDefaults: (tenantId, rows) =>
    db
      .insert(c)
      .values(rows.map(row => ({ ...row, tenantId })))
      .onConflictDoNothing(),

  /* The last place in the list (0 when empty) */
  lastSortOrder: async tenantId => {
    const [row] = await db
      .select({ value: max(c.sortOrder) })
      .from(c)
      .where(scoped(c, tenantId));
    return row?.value ?? 0;
  }
};
