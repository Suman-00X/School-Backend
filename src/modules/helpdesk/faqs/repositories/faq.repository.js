import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { db } from "../../../../common/database/postgres.js";
import { createRepository } from "../../../../common/database/repository.js";
import { helpdeskFaqVotes as votes, helpdeskFaqs as faqs } from "../models/faq.schema.js";

const base = createRepository({
  table: faqs,
  queryKey: "helpdeskFaqs",
  orderBy: [asc(faqs.sortOrder), asc(faqs.question)]
});
const voteBase = createRepository({ table: votes, queryKey: "helpdeskFaqVotes" });

export const faqRepository = {
  ...base,

  /* Every FAQ row the school ever had, removed ones included (are the defaults due?) */
  countEver: (tenantId, { dbc = db } = {}) => dbc.$count(faqs, eq(faqs.tenantId, tenantId))
};

export const faqVoteRepository = {
  ...voteBase,

  /* -> Map(faqId -> { helpful, notHelpful }) */
  countsFor: async (tenantId, faqIds) => {
    if (!faqIds.length) return new Map();
    const rows = await db
      .select({
        faqId: votes.faqId,
        helpful: sql`count(*) FILTER (WHERE ${votes.helpful})::int`,
        notHelpful: sql`count(*) FILTER (WHERE NOT ${votes.helpful})::int`
      })
      .from(votes)
      .where(voteBase.where(tenantId, inArray(votes.faqId, faqIds)))
      .groupBy(votes.faqId);
    return new Map(rows.map(({ faqId, ...counts }) => [faqId, counts]));
  },

  /* -> Map(faqId -> helpful) of one person's votes */
  mineFor: async (tenantId, userId, faqIds) => {
    if (!faqIds.length) return new Map();
    const rows = await voteBase.findMany(tenantId, {
      conditions: [eq(votes.userId, userId), inArray(votes.faqId, faqIds)]
    });
    return new Map(rows.map(row => [row.faqId, row.helpful]));
  },

  findMine: (tenantId, faqId, userId, { dbc } = {}) =>
    voteBase.findOne(tenantId, [and(eq(votes.faqId, faqId), eq(votes.userId, userId))], { dbc })
};

describeDuplicates({
  helpdesk_faqs_tenant_question_uq: ({ question }) => `There is already an FAQ "${question}"`
});
