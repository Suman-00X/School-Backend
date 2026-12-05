import { desc, eq, lte } from "drizzle-orm";
import { platformDb } from "../../../../common/tenancy/context.js";
import { platformTenantTombstones, platformTenants } from "../../../../common/tenancy/registry.schema.js";

export const tombstoneRepository = {
  /* The registry entry goes (its login directory rows with it, by cascade) and the tombstone is
     written, in one transaction */
  replaceSchool: (record, tombstone) =>
    platformDb().transaction(async tx => {
      const [row] = await tx.insert(platformTenantTombstones).values(tombstone).onConflictDoNothing().returning();
      await tx.delete(platformTenants).where(eq(platformTenants.id, record.id));
      return row ?? null;
    }),

  list: () => platformDb().select().from(platformTenantTombstones).orderBy(desc(platformTenantTombstones.deletedAt)),

  /* Schools whose deletion date has come */
  dueForDeletion: now => platformDb().select().from(platformTenants).where(lte(platformTenants.deletionDueAt, now))
};
