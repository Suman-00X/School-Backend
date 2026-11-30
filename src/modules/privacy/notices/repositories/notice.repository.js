import { and, count, desc, eq, inArray } from "drizzle-orm";
import { createRepository } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { privacyNoticeAcknowledgements, privacyNotices } from "../models/notice.schema.js";

const base = createRepository({
  table: privacyNotices,
  queryKey: "privacyNotices",
  orderBy: desc(privacyNotices.createdAt)
});

export const noticeRepository = {
  ...base,

  /* The notice in force: the latest published version, or null */
  current: async (tenantId, { dbc = db } = {}) => {
    const [latest] = await dbc
      .select()
      .from(privacyNotices)
      .where(base.where(tenantId, eq(privacyNotices.status, "PUBLISHED")))
      .orderBy(desc(privacyNotices.version))
      .limit(1);
    return latest ?? null;
  },

  /* Acknowledgements per notice id */
  acknowledgementCounts: async (tenantId, noticeIds) => {
    if (!noticeIds.length) return new Map();
    const rows = await db
      .select({ noticeId: privacyNoticeAcknowledgements.noticeId, n: count() })
      .from(privacyNoticeAcknowledgements)
      .where(
        and(
          eq(privacyNoticeAcknowledgements.tenantId, tenantId),
          inArray(privacyNoticeAcknowledgements.noticeId, noticeIds)
        )
      )
      .groupBy(privacyNoticeAcknowledgements.noticeId);
    return new Map(rows.map(r => [r.noticeId, Number(r.n)]));
  },

  acknowledged: async (tenantId, noticeId, userId) => {
    const [row] = await db
      .select({ id: privacyNoticeAcknowledgements.id, at: privacyNoticeAcknowledgements.createdAt })
      .from(privacyNoticeAcknowledgements)
      .where(
        and(
          eq(privacyNoticeAcknowledgements.tenantId, tenantId),
          eq(privacyNoticeAcknowledgements.noticeId, noticeId),
          eq(privacyNoticeAcknowledgements.userId, userId)
        )
      )
      .limit(1);
    return row ?? null;
  },

  /* Once per person per version (a repeat changes nothing) */
  acknowledge: (tenantId, { noticeId, version, userId }) =>
    db
      .insert(privacyNoticeAcknowledgements)
      .values({ tenantId, noticeId, version, userId })
      .onConflictDoNothing({ target: [privacyNoticeAcknowledgements.noticeId, privacyNoticeAcknowledgements.userId] })
};
