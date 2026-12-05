import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { platformDb } from "../../../../common/tenancy/context.js";
import { schoolExports } from "../models/schoolExport.registry.js";

export const schoolExportRepository = {
  create: async values => {
    const [row] = await platformDb().insert(schoolExports).values(values).returning();
    return row;
  },

  findById: async id => {
    const [row] = await platformDb().select().from(schoolExports).where(eq(schoolExports.id, id)).limit(1);
    return row ?? null;
  },

  listForSchool: tenantId =>
    platformDb()
      .select()
      .from(schoolExports)
      .where(eq(schoolExports.tenantId, tenantId))
      .orderBy(desc(schoolExports.createdAt))
      .limit(50),

  /* One running at a time per school */
  findInProgress: async tenantId => {
    const [row] = await platformDb()
      .select()
      .from(schoolExports)
      .where(and(eq(schoolExports.tenantId, tenantId), inArray(schoolExports.status, ["QUEUED", "RUNNING"])))
      .limit(1);
    return row ?? null;
  },

  /* The newest finished export -> row or null */
  latestReady: async tenantId => {
    const [row] = await platformDb()
      .select()
      .from(schoolExports)
      .where(and(eq(schoolExports.tenantId, tenantId), eq(schoolExports.status, "READY")))
      .orderBy(desc(schoolExports.createdAt))
      .limit(1);
    return row ?? null;
  },

  expiredBefore: when =>
    platformDb()
      .select()
      .from(schoolExports)
      .where(and(eq(schoolExports.status, "READY"), lt(schoolExports.expiresAt, when))),

  update: async (id, changes) => {
    const [row] = await platformDb().update(schoolExports).set(changes).where(eq(schoolExports.id, id)).returning();
    return row ?? null;
  }
};
