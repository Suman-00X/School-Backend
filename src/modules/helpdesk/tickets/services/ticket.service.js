import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { ROLES } from "../../../../common/auth/roles.js";
import { publish } from "../../../../common/events/events.js";
import { transaction } from "../../../../common/database/postgres.js";
import { fileService } from "../../../files/documents/index.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { nextCode, pad } from "../../../../common/sequences/sequence.service.js";
import { studentService } from "../../../users/students/index.js";
import { categoryService } from "../../categories/index.js";
import { AUTO_CLOSE_DAYS, TICKET_STATUS_LABELS } from "../../shared/constants/helpdesk.constants.js";
import { raiserService } from "../../shared/services/raiser.service.js";
/* SLA disabled (D-89): import { dueTimes, resumedDueTimes } from "../../shared/utils/sla.util.js"; */
import { hashFollowUpToken, newFollowUpToken } from "../../shared/utils/followUp.util.js";
import { addHours } from "../../shared/utils/time.util.js";
import {
  helpdeskTicketEvents as events,
  helpdeskTicketMessages as messages,
  helpdeskTickets as tickets
} from "../models/ticket.schema.js";
import { eventRepository, messageRepository, ticketRepository } from "../repositories/ticket.repository.js";
import { OWNER, TICKET_WITH, raiserActions, raiserTicket, threadOf } from "./ticketView.service.js";

export const HELPDESK_TICKET_RAISED = "helpdesk.ticket.raised";
export const HELPDESK_TICKET_ASSIGNED = "helpdesk.ticket.assigned";
export const HELPDESK_TICKET_REPLIED = "helpdesk.ticket.replied";
export const HELPDESK_TICKET_STATUS_CHANGED = "helpdesk.ticket.statusChanged";
export const HELPDESK_TICKET_REOPENED = "helpdesk.ticket.reopened";
export const HELPDESK_TICKET_TRANSFERRED = "helpdesk.ticket.transferred";
export const HELPDESK_TICKET_WITHDRAWN = "helpdesk.ticket.withdrawn";

const word = status => TICKET_STATUS_LABELS[status].toLowerCase();

/* HD-0001: one running number per school (never reused) */
const nextTicketNumber = (tenantId, options) => nextCode(tenantId, "HELPDESK-TICKET", n => `HD-${pad(n, 4)}`, options);

/* LIKE wildcards in the search are escaped, so "50%" matches literally */
export const searchCondition = q => {
  if (!q) return undefined;
  const pattern = `%${q.replace(/[\\%_]/g, char => `\\${char}`)}%`;
  /* Never by the raiser's name: that would find anonymous tickets by who raised them */
  return or(ilike(tickets.ticketNumber, pattern), ilike(tickets.subject, pattern), ilike(tickets.description, pattern));
};

export const filterConditions = ({ status, type, categoryId, priority, q }) =>
  [
    status && eq(tickets.status, status),
    type && eq(tickets.type, type),
    categoryId && eq(tickets.categoryId, categoryId),
    priority && eq(tickets.priority, priority),
    searchCondition(q)
  ].filter(Boolean);

/* For both sides: one timeline entry. `anonymous`: the raiser of an anonymous ticket, stored
   without an actor (AUD-141) */
export const recordEvent = (
  ctx,
  ticketId,
  { kind, isPublic = false, byRaiser = false, details = {}, system = false, anonymous = false },
  { dbc } = {}
) =>
  eventRepository.create(
    ctx.tenantId,
    { ticketId, kind, isPublic, byRaiser, actorId: system || anonymous ? null : ctx.userId, details },
    { dbc }
  );

/* The signed-in person's tickets: those they raised, and the anonymous ones whose follow-up
   token they sent (ctx.followUp: the hashes, myTicket.controller.js) */
const ownedBy = ctx =>
  or(
    ctx.userId ? eq(tickets.raisedBy, ctx.userId) : undefined,
    ctx.followUp?.length ? inArray(tickets.reporterTokenHash, ctx.followUp) : undefined
  ) ?? sql`false`;

/* An anonymous ticket raised before migration 0082 still names its raiser. Once the raiser
   sends its follow-up token back (so the web app kept it), the link goes: raised_by, the
   author of their replies, the actor of their events and the uploader of their files. */
const unlinkRaiser = async (ctx, ticket) => {
  const userId = ticket.raisedBy;
  await transaction(async tx => {
    await ticketRepository.update(ctx.tenantId, ticket.id, { raisedBy: null }, { dbc: tx });
    await tx
      .update(messages)
      .set({ authorId: null })
      .where(and(eq(messages.tenantId, ctx.tenantId), eq(messages.ticketId, ticket.id), eq(messages.byRaiser, true)));
    await tx
      .update(events)
      .set({ actorId: null })
      .where(and(eq(events.tenantId, ctx.tenantId), eq(events.ticketId, ticket.id), eq(events.byRaiser, true)));
  });
  const replies = await messageRepository.findMany(ctx.tenantId, {
    conditions: [eq(messages.ticketId, ticket.id), eq(messages.byRaiser, true)]
  });
  await fileService.disown(ctx, userId, [
    { ownerType: OWNER.TICKET, ownerIds: [ticket.id] },
    { ownerType: OWNER.MESSAGE, ownerIds: replies.map(reply => reply.id) }
  ]);
  ticket.raisedBy = null;
};

/* Still linked although the raiser sent its token: unlink it now */
const linkedButHeld = (ctx, ticket) =>
  ticket.isAnonymous && ticket.raisedBy && ticket.reporterTokenHash && ctx.followUp?.includes(ticket.reporterTokenHash);

/* The ticket as raised by the signed-in person (or held by its follow-up token), or 404 */
const loadOwn = async (ctx, ticketId, options = {}) => {
  const ticket = await ticketRepository.findOne(ctx.tenantId, [eq(tickets.id, ticketId), ownedBy(ctx)], {
    with: TICKET_WITH,
    ...options
  });
  if (!ticket) throw notFound("Ticket");
  if (linkedButHeld(ctx, ticket)) await unlinkRaiser(ctx, ticket);
  return ticket;
};

const ownDetail = async (ctx, ticketId) => {
  const ticket = await loadOwn(ctx, ticketId);
  return { ...raiserTicket(ticket), ...(await threadOf(ctx, ticket, { forRaiser: true })) };
};

/* A follow-up token for an anonymous ticket that still names its raiser (raised before
   migration 0082): returned once in the list, and the link goes when it comes back */
const handOver = async (ctx, ticket) => {
  const token = newFollowUpToken();
  await ticketRepository.update(ctx.tenantId, ticket.id, { reporterTokenHash: hashFollowUpToken(token) });
  return token;
};

/* The student a ticket may name: a parent's own child; a student is their own; staff, a
   student they may pick (raiserService.pickableStudents). Never on an anonymous ticket, which
   would say who raised it. */
const studentFor = async (ctx, { studentId, isAnonymous }) => {
  const own = await raiserService.ownStudentIds(ctx);
  if (isAnonymous) {
    if (studentId) throw unprocessable("An anonymous ticket can't name a student: that would tell who raised it");
    return null;
  }
  if (own === null) {
    if (!studentId) return null;
    const [pickable] = await raiserService.pickableStudents(ctx, { studentId, limit: 1 });
    if (pickable) return studentId;
    if (ctx.role === ROLES.TEACHER && (await studentService.findManyByIds(ctx, [studentId])).length) {
      throw unprocessable("You can raise a ticket about the students of the sections you teach");
    }
    throw notFound("Student enrolled this year");
  }
  if (ctx.role === "STUDENT") return own[0] ?? null;
  if (studentId && !own.includes(studentId)) throw notFound("Student");
  return studentId ?? null;
};

export const ticketService = {
  /* Raise a ticket in a category the raiser's role may use */
  raise: async (ctx, { categoryId, type, priority, subject, description, studentId, isAnonymous }) => {
    const raisable = await categoryService.raisable(ctx);
    const category = raisable.find(c => c.id === categoryId);
    if (!category) {
      const exists = await categoryService.findById(ctx, categoryId);
      if (!exists) throw notFound("Helpdesk category");
      throw unprocessable(
        exists.isEnabled
          ? `You can't raise tickets in ${exists.name}. Choose another category.`
          : `${exists.name} is not taking new tickets. Choose another category.`
      );
    }
    if (isAnonymous && !category.allowAnonymous) {
      throw unprocessable(`${category.name} does not take anonymous tickets`);
    }
    const student = await studentFor(ctx, { studentId, isAnonymous });
    /* Anonymous (AUD-141): no raiser on the row; the raiser holds the follow-up token */
    const reporterToken = isAnonymous ? newFollowUpToken() : null;
    const reporterTokenHash = reporterToken && hashFollowUpToken(reporterToken);

    const ticketId = await transaction(async tx => {
      const ticket = await ticketRepository.create(
        ctx.tenantId,
        {
          ticketNumber: await nextTicketNumber(ctx.tenantId, { dbc: tx }),
          type,
          categoryId,
          subject,
          description,
          priority,
          raisedBy: isAnonymous ? null : ctx.userId,
          reporterTokenHash,
          raiserGroup: raiserService.groupOf(ctx.role),
          isAnonymous,
          studentId: student
          /* SLA disabled (D-89): ...dueTimes(category) */
        },
        { dbc: tx }
      );
      await recordEvent(
        ctx,
        ticket.id,
        { kind: "CREATED", isPublic: true, byRaiser: true, anonymous: isAnonymous },
        { dbc: tx }
      );
      return ticket.id;
    });

    await publish(HELPDESK_TICKET_RAISED, { tenantId: ctx.tenantId, ticketId });
    if (!reporterToken) return ownDetail(ctx, ticketId);
    /* Shown once: the web app keeps it on the device and sends it back to follow the ticket */
    const detail = await ownDetail({ ...ctx, followUp: [...(ctx.followUp ?? []), reporterTokenHash] }, ticketId);
    return { ...detail, reporterToken };
  },

  /* The tickets the signed-in person raised or holds the follow-up token of, newest first. An
     anonymous one that still names them gets a token (reporterToken, once) or, when they sent
     it back, loses the link. */
  listOwn: async (ctx, query) => {
    const result = await ticketRepository.list(ctx.tenantId, {
      page: query.page,
      limit: query.limit,
      with: TICKET_WITH,
      orderBy: [desc(tickets.createdAt)],
      conditions: [ownedBy(ctx), ...filterConditions(query)]
    });
    const now = new Date();
    const rows = [];
    for (const row of result.rows) {
      const view = raiserTicket(row, now);
      if (row.isAnonymous && row.raisedBy) {
        if (linkedButHeld(ctx, row)) await unlinkRaiser(ctx, row);
        else view.reporterToken = await handOver(ctx, row);
      }
      rows.push(view);
    }
    return { ...result, rows };
  },

  getOwn: ownDetail,

  /* The raiser answers (an ON_HOLD ticket goes back to the handlers) */
  replyOwn: async (ctx, ticketId, { body }) => {
    const ticket = await loadOwn(ctx, ticketId);
    if (!raiserActions(ticket).canReply) {
      throw conflict(
        ticket.status === "RESOLVED"
          ? "This ticket is resolved. Reopen it if the problem is not solved."
          : `This ticket is ${word(ticket.status)}, so it takes no more replies`
      );
    }
    const now = new Date();
    const messageId = await transaction(async tx => {
      const message = await messageRepository.create(
        ctx.tenantId,
        { ticketId, authorId: ticket.isAnonymous ? null : ctx.userId, byRaiser: true, body },
        { dbc: tx }
      );
      if (ticket.status === "ON_HOLD") {
        const moved = await ticketRepository.transition(
          ctx.tenantId,
          ticketId,
          "ON_HOLD",
          /* SLA disabled (D-89): ...resumedDueTimes(ticket, now) restarted the paused clock */
          { status: "IN_PROGRESS", lastActivityAt: now },
          { dbc: tx }
        );
        if (!moved) throw conflict("This ticket changed a moment ago; refresh to see it");
        await recordEvent(
          ctx,
          ticketId,
          {
            kind: "STATUS_CHANGED",
            isPublic: true,
            byRaiser: true,
            anonymous: ticket.isAnonymous,
            details: { from: "ON_HOLD", to: "IN_PROGRESS", auto: true }
          },
          { dbc: tx }
        );
      } else {
        await ticketRepository.update(ctx.tenantId, ticketId, { lastActivityAt: now }, { dbc: tx });
      }
      return message.id;
    });
    await publish(HELPDESK_TICKET_REPLIED, { tenantId: ctx.tenantId, ticketId, messageId });
    return ownDetail(ctx, ticketId);
  },

  /* Within the reopen window after it was resolved: back to the handlers, with a fresh
     resolution clock */
  reopen: async (ctx, ticketId, { reason }) => {
    const ticket = await loadOwn(ctx, ticketId);
    if (!raiserActions(ticket).canReopen) {
      if (ticket.status === "RESOLVED") {
        throw unprocessable(`A resolved ticket can be reopened for ${AUTO_CLOSE_DAYS} days; please raise a new ticket`);
      }
      throw conflict(`This ticket is ${word(ticket.status)}; only a resolved ticket can be reopened`);
    }
    /* SLA disabled (D-89): const category = await categoryService.findById(ctx, ticket.categoryId); */
    const now = new Date();
    await transaction(async tx => {
      const moved = await ticketRepository.transition(
        ctx.tenantId,
        ticketId,
        "RESOLVED",
        {
          status: "REOPENED",
          reopenCount: ticket.reopenCount + 1,
          resolvedAt: null,
          resolvedBy: null,
          resolutionNote: null,
          rating: null,
          ratingComment: null,
          ratedAt: null,
          /* SLA disabled (D-89): resolutionDueAt: addHours(now, category.resolutionHours), */
          lastActivityAt: now
        },
        { dbc: tx }
      );
      if (!moved) throw conflict("This ticket changed a moment ago; refresh to see it");
      await messageRepository.create(
        ctx.tenantId,
        { ticketId, authorId: ticket.isAnonymous ? null : ctx.userId, byRaiser: true, body: reason },
        { dbc: tx }
      );
      await recordEvent(
        ctx,
        ticketId,
        { kind: "REOPENED", isPublic: true, byRaiser: true, anonymous: ticket.isAnonymous },
        { dbc: tx }
      );
    });
    await publish(HELPDESK_TICKET_REOPENED, { tenantId: ctx.tenantId, ticketId });
    return ownDetail(ctx, ticketId);
  },

  /* Once, after it was resolved or closed */
  rate: async (ctx, ticketId, { rating, comment }) => {
    const ticket = await loadOwn(ctx, ticketId);
    if (ticket.rating !== null) throw conflict("You have already rated this ticket");
    if (!raiserActions(ticket).canRate) throw conflict("A ticket can be rated once it is resolved");
    await transaction(async tx => {
      await ticketRepository.update(
        ctx.tenantId,
        ticketId,
        { rating, ratingComment: comment || null, ratedAt: new Date() },
        { dbc: tx }
      );
      await recordEvent(
        ctx,
        ticketId,
        { kind: "RATED", isPublic: true, byRaiser: true, anonymous: ticket.isAnonymous, details: { rating } },
        { dbc: tx }
      );
    });
    return ownDetail(ctx, ticketId);
  },

  /* The raiser withdraws it while it is still being worked on */
  withdraw: async (ctx, ticketId, { reason }) => {
    const ticket = await loadOwn(ctx, ticketId);
    if (!raiserActions(ticket).canWithdraw)
      throw conflict(`This ticket is ${word(ticket.status)}; it can't be withdrawn`);
    await transaction(async tx => {
      const moved = await ticketRepository.transition(
        ctx.tenantId,
        ticketId,
        ticket.status,
        {
          status: "CANCELLED",
          cancelledAt: new Date(),
          cancelReason: reason || null,
          /* SLA disabled (D-89): onHoldSince: null, */
          lastActivityAt: new Date()
        },
        { dbc: tx }
      );
      if (!moved) throw conflict("This ticket changed a moment ago; refresh to see it");
      await recordEvent(
        ctx,
        ticketId,
        {
          kind: "WITHDRAWN",
          isPublic: true,
          byRaiser: true,
          anonymous: ticket.isAnonymous,
          details: reason ? { note: reason } : {}
        },
        { dbc: tx }
      );
    });
    await publish(HELPDESK_TICKET_WITHDRAWN, { tenantId: ctx.tenantId, ticketId });
    return ownDetail(ctx, ticketId);
  },

  /* Job body: resolved tickets the raiser left alone for the reopen window close by themselves */
  autoClose: async ctx => {
    const before = addHours(new Date(), -AUTO_CLOSE_DAYS * 24);
    return transaction(async tx => {
      const closed = await ticketRepository.closeResolvedBefore(ctx.tenantId, before, { dbc: tx });
      for (const { id } of closed) {
        await recordEvent(
          ctx,
          id,
          { kind: "AUTO_CLOSED", isPublic: true, system: true, details: { days: AUTO_CLOSE_DAYS } },
          { dbc: tx }
        );
      }
      return closed.length;
    });
  },

  /* For the attachments service: the raiser's own ticket */
  loadOwn,

  /* For the notification subscriber (no access check, nothing masked: the subscriber masks) */
  findById: (ctx, ticketId) => ticketRepository.findById(ctx.tenantId, ticketId, { with: TICKET_WITH }),
  findMessage: (ctx, messageId) => messageRepository.findById(ctx.tenantId, messageId),
  findEvent: (ctx, eventId) => eventRepository.findById(ctx.tenantId, eventId)
};
