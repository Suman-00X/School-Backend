import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { platformDb } from "../../../../common/tenancy/context.js";
import {
  platformMessageReceipts as receipts,
  platformMessageUsage as usage,
  platformMessagingLimits as limits,
  platformTenants
} from "../../../../common/tenancy/registry.schema.js";

/* Statuses only move forward: a late "sent" report never undoes "delivered" */
const RANK = { QUEUED: 0, SENT: 1, DELIVERED: 2, FAILED: 2 };

/* Usage, limits and delivery receipts in the platform database (AUD-033) */
export const platformMessagingRepository = {
  /* The school's monthly limit on a channel, or null */
  capFor: async (tenantId, channel) => {
    const [row] = await platformDb()
      .select({ monthlyCap: limits.monthlyCap })
      .from(limits)
      .where(and(eq(limits.tenantId, tenantId), eq(limits.channel, channel)))
      .limit(1);
    return row?.monthlyCap ?? null;
  },

  capsFor: async tenantId =>
    Object.fromEntries(
      (await platformDb().select().from(limits).where(eq(limits.tenantId, tenantId))).map(row => [
        row.channel,
        row.monthlyCap
      ])
    ),

  /* null removes the limit */
  setCap: (tenantId, channel, monthlyCap) =>
    monthlyCap === null
      ? platformDb()
          .delete(limits)
          .where(and(eq(limits.tenantId, tenantId), eq(limits.channel, channel)))
      : platformDb()
          .insert(limits)
          .values({ tenantId, channel, monthlyCap })
          .onConflictDoUpdate({
            target: [limits.tenantId, limits.channel],
            set: { monthlyCap, updatedAt: sql`now()` }
          }),

  /* Count one message, unless the school reached its limit: atomic, so parallel sends never
     pass the limit together -> the new count, or null when the limit is reached */
  reserve: async (tenantId, channel, month, cap) => {
    if (cap !== null && cap <= 0) return null;
    const { rows } = await platformDb().execute(sql`
      INSERT INTO platform_message_usage (tenant_id, channel, month, count) VALUES (${tenantId}, ${channel}, ${month}, 1)
      ON CONFLICT (tenant_id, channel, month) DO UPDATE
        SET count = platform_message_usage.count + 1, updated_at = now()
        WHERE ${cap}::integer IS NULL OR platform_message_usage.count < ${cap}::integer
      RETURNING count`);
    return rows[0] ? Number(rows[0].count) : null;
  },

  /* The provider did not take it after all */
  release: (tenantId, channel, month) =>
    platformDb().execute(sql`
      UPDATE platform_message_usage SET count = count - 1, updated_at = now()
      WHERE tenant_id = ${tenantId} AND channel = ${channel} AND month = ${month} AND count > 0`),

  /* One school's counts from a month on -> [{ channel, month, count }] */
  usageSince: (tenantId, fromMonth) =>
    platformDb()
      .select({ channel: usage.channel, month: usage.month, count: usage.count })
      .from(usage)
      .where(and(eq(usage.tenantId, tenantId), gte(usage.month, fromMonth)))
      .orderBy(desc(usage.month), usage.channel),

  /* Every school's counts for a month (the platform owner's report) */
  usageForMonth: month =>
    platformDb()
      .select({
        code: platformTenants.code,
        name: platformTenants.name,
        tenantId: usage.tenantId,
        channel: usage.channel,
        count: usage.count
      })
      .from(usage)
      .innerJoin(platformTenants, eq(platformTenants.id, usage.tenantId))
      .where(eq(usage.month, month))
      .orderBy(platformTenants.code, usage.channel),

  /* A provider accepted a message: remember where its reports go */
  recordReceipt: ({ provider, providerMessageId, tenantId, channel, templateKey, refType, refId, status }) =>
    platformDb()
      .insert(receipts)
      .values({ provider, providerMessageId, tenantId, channel, templateKey, refType, refId, status })
      .onConflictDoNothing(),

  /* A report: the receipt moves forward -> the receipt (with the previous status), or null
     when unknown or not newer */
  applyReport: async (provider, providerMessageId, status, error) => {
    const [row] = await platformDb()
      .select()
      .from(receipts)
      .where(and(eq(receipts.provider, provider), eq(receipts.providerMessageId, providerMessageId)))
      .limit(1);
    if (!row || (RANK[status] ?? -1) <= (RANK[row.status] ?? -1)) return null;
    await platformDb()
      .update(receipts)
      .set({ status, error: error ?? null, updatedAt: sql`now()` })
      .where(eq(receipts.id, row.id));
    return { ...row, previousStatus: row.status, status, error };
  },

  receiptsFor: (tenantId, refIds) =>
    refIds.length
      ? platformDb()
          .select()
          .from(receipts)
          .where(and(eq(receipts.tenantId, tenantId), inArray(receipts.refId, refIds)))
      : [],

  /* Housekeeping: receipts older than the retention */
  pruneReceipts: async days => {
    const removed = await platformDb()
      .delete(receipts)
      .where(lt(receipts.createdAt, sql`now() - make_interval(days => ${days})`))
      .returning({ id: receipts.id });
    return removed.length;
  }
};
