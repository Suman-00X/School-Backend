import { and, count, desc, eq, gte, like, lte } from "drizzle-orm";
import { platformDb } from "../../../../common/tenancy/context.js";
import { platformAuditLog } from "../models/platformAudit.registry.js";

const escapeLike = text => text.replace(/[\\%_]/g, char => `\\${char}`);

export const platformAuditRepository = {
  insert: async values => {
    const [row] = await platformDb().insert(platformAuditLog).values(values).returning();
    return row;
  },

  /* Newest first. action: an exact action or a prefix ending in "." ("school.") */
  list: async ({ tenantId, systemAdminId, action, outcome, from, to, page = 1, limit = 50 }) => {
    const where = and(
      tenantId ? eq(platformAuditLog.tenantId, tenantId) : undefined,
      systemAdminId ? eq(platformAuditLog.systemAdminId, systemAdminId) : undefined,
      action
        ? action.endsWith(".")
          ? like(platformAuditLog.action, `${escapeLike(action)}%`)
          : eq(platformAuditLog.action, action)
        : undefined,
      outcome ? eq(platformAuditLog.outcome, outcome) : undefined,
      from ? gte(platformAuditLog.occurredAt, from) : undefined,
      to ? lte(platformAuditLog.occurredAt, to) : undefined
    );
    const [rows, [{ total }]] = await Promise.all([
      platformDb()
        .select()
        .from(platformAuditLog)
        .where(where)
        .orderBy(desc(platformAuditLog.occurredAt), desc(platformAuditLog.id))
        .limit(limit)
        .offset((page - 1) * limit),
      platformDb().select({ total: count() }).from(platformAuditLog).where(where)
    ]);
    return { rows, meta: { page, limit, total: Number(total), totalPages: Math.ceil(Number(total) / limit) } };
  }
};
