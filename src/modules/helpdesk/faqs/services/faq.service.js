import { eq, ilike, isNull, or, sql } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { notFound } from "../../../../common/http/errors.js";
import { categoryService } from "../../categories/index.js";
import { DEFAULT_FAQS } from "../../shared/constants/helpdesk.constants.js";
import { raiserService } from "../../shared/services/raiser.service.js";
import { helpdeskFaqVotes as votes, helpdeskFaqs as faqs } from "../models/faq.schema.js";
import { faqRepository, faqVoteRepository } from "../repositories/faq.repository.js";

const PERSON = { columns: { id: true, firstName: true, lastName: true } };
const WITH = { category: { columns: { id: true, name: true } }, updater: PERSON };

/* LIKE wildcards in the input are escaped, so "50%" matches literally */
const like = word => `%${word.replace(/[\\%_]/g, char => `\\${char}`)}%`;

/* Words worth matching in a question or a ticket's subject ("the", "my" are not) */
const wordsOf = q =>
  [
    ...new Set(
      (q ?? "")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(word => word.length >= 3)
    )
  ].slice(0, 8);

/* More of the words in the question than in the answer ranks higher */
const scoreOf = (faq, words) =>
  words.reduce(
    (score, word) =>
      score + (faq.question.toLowerCase().includes(word) ? 3 : 0) + (faq.answer.toLowerCase().includes(word) ? 1 : 0),
    0
  );

const anyWord = words =>
  words.length
    ? or(...words.flatMap(word => [ilike(faqs.question, like(word)), ilike(faqs.answer, like(word))]))
    : undefined;

/* Managers: everything, with the votes */
const managerView = (faq, counts) => ({ ...faq, votes: counts.get(faq.id) ?? { helpful: 0, notHelpful: 0 } });

/* Readers: the article, never who wrote it or the vote counts */
const readerView = (faq, myVote) => ({
  id: faq.id,
  question: faq.question,
  answer: faq.answer,
  categoryId: faq.categoryId,
  category: faq.category ?? null,
  updatedAt: faq.updatedAt,
  /* true / false: their "Was this helpful?" answer; null: not voted */
  myVote: myVote ?? null
});

const load = async (ctx, faqId) => {
  const faq = await faqRepository.findById(ctx.tenantId, faqId, { with: WITH });
  if (!faq) throw notFound("FAQ");
  return faq;
};

const assertCategory = async (ctx, categoryId) => {
  if (categoryId && !(await categoryService.findById(ctx, categoryId))) throw notFound("Helpdesk category");
};

/* Published and for the caller's group */
const readable = ctx => [
  eq(faqs.isPublished, true),
  sql`${faqs.audience} @> ARRAY[${raiserService.groupOf(ctx.role)}]::text[]`
];

export const faqService = {
  /* The school's starting FAQs, once: when it has never had any (the migration seeded schools
     that existed then), filed under the default categories of those names */
  ensureDefaults: async ctx => {
    if (await faqRepository.countEver(ctx.tenantId)) return;
    await categoryService.ensureDefaults(ctx);
    const categories = await categoryService.list(ctx);
    const idOf = name => categories.find(c => c.name === name)?.id ?? null;
    await transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`helpdesk-faqs:${ctx.tenantId}`}, 0))`);
      if (await faqRepository.countEver(ctx.tenantId, { dbc: tx })) return;
      await faqRepository.createMany(
        ctx.tenantId,
        DEFAULT_FAQS.map(({ category, ...faq }, index) => ({
          ...faq,
          categoryId: idOf(category),
          isPublished: true,
          publishedAt: new Date(),
          sortOrder: index + 1
        })),
        { dbc: tx }
      );
    });
  },

  /* Managers: every FAQ, drafts included, in order */
  list: async (ctx, { page, limit, q, categoryId, status }) => {
    await faqService.ensureDefaults(ctx);
    const result = await faqRepository.list(ctx.tenantId, {
      page,
      limit,
      with: WITH,
      conditions: [
        anyWord(wordsOf(q)),
        categoryId && eq(faqs.categoryId, categoryId),
        status && eq(faqs.isPublished, status === "PUBLISHED")
      ].filter(Boolean)
    });
    const counts = await faqVoteRepository.countsFor(
      ctx.tenantId,
      result.rows.map(row => row.id)
    );
    return { ...result, rows: result.rows.map(row => managerView(row, counts)) };
  },

  getById: async (ctx, faqId) => {
    const faq = await load(ctx, faqId);
    return managerView(faq, await faqVoteRepository.countsFor(ctx.tenantId, [faqId]));
  },

  create: async (ctx, data) => {
    await faqService.ensureDefaults(ctx);
    await assertCategory(ctx, data.categoryId);
    const isPublished = data.isPublished ?? false;
    const faq = await faqRepository.create(ctx.tenantId, {
      sortOrder: 0,
      ...data,
      categoryId: data.categoryId ?? null,
      isPublished,
      publishedAt: isPublished ? new Date() : null,
      createdBy: ctx.userId,
      updatedBy: ctx.userId
    });
    return faqService.getById(ctx, faq.id);
  },

  /* Publishing stamps publishedAt; taking it back to draft clears it */
  update: async (ctx, faqId, data) => {
    const faq = await load(ctx, faqId);
    if (data.categoryId) await assertCategory(ctx, data.categoryId);
    const publishing = data.isPublished !== undefined && data.isPublished !== faq.isPublished;
    await faqRepository.update(ctx.tenantId, faqId, {
      ...data,
      ...(publishing && { publishedAt: data.isPublished ? new Date() : null }),
      updatedBy: ctx.userId
    });
    return faqService.getById(ctx, faqId);
  },

  remove: async (ctx, faqId) => {
    const faq = await load(ctx, faqId);
    await transaction(async tx => {
      await faqVoteRepository.softDeleteWhere(ctx.tenantId, [eq(votes.faqId, faqId)], { dbc: tx });
      await faqRepository.softDelete(ctx.tenantId, faqId, { dbc: tx });
    });
    return faq;
  },

  /* Readers: the published FAQs for their group. categoryId: that category's and the general
     ones. q: any of its words (a question, or the subject being typed in the raise form),
     best matches first; without q, in the school's order. */
  forReader: async (ctx, { q, categoryId, limit }) => {
    await faqService.ensureDefaults(ctx);
    const words = wordsOf(q);
    const rows = await faqRepository.findMany(ctx.tenantId, {
      with: WITH,
      conditions: [
        ...readable(ctx),
        categoryId && or(eq(faqs.categoryId, categoryId), isNull(faqs.categoryId)),
        anyWord(words)
      ].filter(Boolean)
    });
    const ranked = words.length
      ? rows
          .map((row, index) => ({ row, index, score: scoreOf(row, words) }))
          .sort((a, b) => b.score - a.score || a.index - b.index)
          .map(entry => entry.row)
      : rows;
    const shown = ranked.slice(0, limit);
    const mine = await faqVoteRepository.mineFor(
      ctx.tenantId,
      ctx.userId,
      shown.map(row => row.id)
    );
    return shown.map(row => readerView(row, mine.get(row.id)));
  },

  /* "Was this helpful?": one answer per person; a new one replaces it */
  vote: async (ctx, faqId, { helpful }) => {
    const faq = await faqRepository.findOne(ctx.tenantId, [eq(faqs.id, faqId), ...readable(ctx)], { with: WITH });
    if (!faq) throw notFound("FAQ");
    await transaction(async tx => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`helpdesk-faq-vote:${faqId}:${ctx.userId}`}, 0))`
      );
      const existing = await faqVoteRepository.findMine(ctx.tenantId, faqId, ctx.userId, { dbc: tx });
      if (existing) await faqVoteRepository.update(ctx.tenantId, existing.id, { helpful }, { dbc: tx });
      else await faqVoteRepository.create(ctx.tenantId, { faqId, userId: ctx.userId, helpful }, { dbc: tx });
    });
    return readerView(faq, helpful);
  }
};
