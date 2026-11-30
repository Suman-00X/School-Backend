import { eq, sql } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { getTenant } from "../../../../common/tenancy/tenant.service.js";
import { NOTICE_TEMPLATE_BODY, NOTICE_TEMPLATE_TITLE } from "../../shared/constants/noticeTemplate.js";
import { privacyNotices } from "../models/notice.schema.js";
import { noticeRepository } from "../repositories/notice.repository.js";

const load = async (ctx, noticeId) => {
  const notice = await noticeRepository.findById(ctx.tenantId, noticeId);
  if (!notice) throw notFound("Privacy notice");
  return notice;
};

/* The product's template with the school's name in it: to be reviewed, never in force by itself */
const template = async ctx => {
  const school = (await getTenant(ctx.tenantId))?.name ?? "the school";
  return {
    id: null,
    status: "TEMPLATE",
    version: null,
    title: NOTICE_TEMPLATE_TITLE,
    body: NOTICE_TEMPLATE_BODY.replaceAll("{{school}}", school),
    fromTemplate: true,
    reviewRequired: true,
    publishedAt: null
  };
};

const view = notice => notice && { ...notice, reviewRequired: false };

export const noticeService = {
  /* Every version and the draft, newest first, with how many people acknowledged each */
  list: async ctx => {
    const notices = await noticeRepository.findMany(ctx.tenantId);
    const counts = await noticeRepository.acknowledgementCounts(
      ctx.tenantId,
      notices.map(n => n.id)
    );
    const current = notices.filter(n => n.status === "PUBLISHED").sort((a, b) => b.version - a.version)[0];
    return {
      current: current?.id ?? null,
      notices: notices.map(n => ({
        ...view(n),
        inForce: n.id === current?.id,
        acknowledgements: counts.get(n.id) ?? 0
      }))
    };
  },

  template,

  getById: async (ctx, noticeId) => view(await load(ctx, noticeId)),

  /* One draft at a time; fromTemplate starts from the template, else from the notice in force */
  createDraft: async (ctx, { title, body, fromTemplate = false }) => {
    if (await noticeRepository.exists(ctx.tenantId, [eq(privacyNotices.status, "DRAFT")]))
      throw conflict("A draft already exists: edit or publish it");
    const start = fromTemplate
      ? await template(ctx)
      : ((await noticeRepository.current(ctx.tenantId)) ?? (await template(ctx)));
    return view(
      await noticeRepository.create(ctx.tenantId, {
        status: "DRAFT",
        title: title ?? start.title,
        body: body ?? start.body,
        fromTemplate: !title && !body && Boolean(start.fromTemplate),
        createdBy: ctx.userId,
        updatedBy: ctx.userId
      })
    );
  },

  update: async (ctx, noticeId, changes) => {
    const notice = await load(ctx, noticeId);
    if (notice.status !== "DRAFT")
      throw conflict(`Version ${notice.version} is published and cannot change: start a new draft`);
    return view(
      await noticeRepository.update(ctx.tenantId, noticeId, { ...changes, fromTemplate: false, updatedBy: ctx.userId })
    );
  },

  remove: async (ctx, noticeId) => {
    const notice = await load(ctx, noticeId);
    if (notice.status !== "DRAFT") throw conflict("A published notice is kept as a record");
    await noticeRepository.softDelete(ctx.tenantId, noticeId);
    return view(notice);
  },

  /* The draft becomes the next version and the notice in force; everyone acknowledges it again */
  publish: async (ctx, noticeId) => {
    const notice = await load(ctx, noticeId);
    if (notice.status !== "DRAFT") throw conflict(`Version ${notice.version} is already published`);
    if (notice.fromTemplate)
      throw unprocessable("This draft is the unchanged template: review and edit it for your school before publishing");
    return view(
      await transaction(async tx => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`privacy-notice:${ctx.tenantId}`}, 0))`);
        const [{ next }] = (
          await tx.execute(
            sql`SELECT coalesce(max(version), 0) + 1 AS next FROM privacy_notices WHERE tenant_id = ${ctx.tenantId}`
          )
        ).rows;
        return noticeRepository.update(
          ctx.tenantId,
          noticeId,
          { status: "PUBLISHED", version: Number(next), publishedAt: new Date(), publishedBy: ctx.userId },
          { dbc: tx }
        );
      })
    );
  },

  /* For everyone signed in: the notice in force (or the template, marked as not yet published by
     the school) and whether they have acknowledged it */
  forMe: async ctx => {
    const current = await noticeRepository.current(ctx.tenantId);
    if (!current) return { notice: await template(ctx), published: false, acknowledged: false, acknowledgedAt: null };
    const ack = await noticeRepository.acknowledged(ctx.tenantId, current.id, ctx.userId);
    return { notice: view(current), published: true, acknowledged: Boolean(ack), acknowledgedAt: ack?.at ?? null };
  },

  acknowledge: async (ctx, noticeId) => {
    const current = await noticeRepository.current(ctx.tenantId);
    if (!current || current.id !== noticeId)
      throw unprocessable("Only the notice in force can be acknowledged: reload it and try again");
    await noticeRepository.acknowledge(ctx.tenantId, { noticeId, version: current.version, userId: ctx.userId });
    return noticeService.forMe(ctx);
  },

  /* For consent records: the notice in force { id, version } or null */
  inForce: async ctx => {
    const current = await noticeRepository.current(ctx.tenantId);
    return current ? { id: current.id, version: current.version } : null;
  }
};
