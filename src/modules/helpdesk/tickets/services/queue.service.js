import { desc, eq, inArray, isNull, or } from "drizzle-orm";
import { hasPermission } from "../../../../common/auth/grants.js";
import { publish } from "../../../../common/events/events.js";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { categoryService } from "../../categories/index.js";
import {
  ACTIVE_STATUSES,
  FINISHED_STATUSES,
  NEXT_STATUSES,
  TICKET_STATUS_LABELS
} from "../../shared/constants/helpdesk.constants.js";
/* SLA disabled (D-89): import { resumedDueTimes } from "../../shared/utils/sla.util.js"; */
import { helpdeskTickets as tickets } from "../models/ticket.schema.js";
import { TICKET_PERMISSIONS } from "../permissions/ticket.permissions.js";
import { messageRepository, ticketRepository } from "../repositories/ticket.repository.js";
import {
  HELPDESK_TICKET_ASSIGNED,
  HELPDESK_TICKET_REPLIED,
  HELPDESK_TICKET_STATUS_CHANGED,
  HELPDESK_TICKET_TRANSFERRED,
  filterConditions,
  recordEvent
} from "./ticket.service.js";
import { TICKET_WITH, staffTicket, threadOf } from "./ticketView.service.js";

const word = status => TICKET_STATUS_LABELS[status].toLowerCase();
const fullName = person => `${person.firstName} ${person.lastName}`.trim();
const CHANGED = "This ticket changed a moment ago; refresh to see it";

/* What the signed-in employee works: every ticket (the principal and admins), else the
   categories they handle plus tickets assigned to them. Memoised on the request context. */
const scopeOf = async ctx => {
  if (!ctx.helpdeskScope) {
    const [manager, categoryIds] = await Promise.all([
      hasPermission(ctx, TICKET_PERMISSIONS.manage),
      categoryService.handledBy(ctx, ctx.userId)
    ]);
    ctx.helpdeskScope = { manager, categoryIds };
  }
  return ctx.helpdeskScope;
};

/* null = no restriction */
const visibility = (ctx, scope) => {
  if (scope.manager) return null;
  return scope.categoryIds.length
    ? or(inArray(tickets.categoryId, scope.categoryIds), eq(tickets.assigneeId, ctx.userId))
    : eq(tickets.assigneeId, ctx.userId);
};

const VIEWS = {
  MINE: ctx => [eq(tickets.assigneeId, ctx.userId), inArray(tickets.status, ACTIVE_STATUSES)],
  UNASSIGNED: () => [isNull(tickets.assigneeId), inArray(tickets.status, ACTIVE_STATUSES)],
  OPEN: () => [inArray(tickets.status, ACTIVE_STATUSES)],
  /* SLA disabled (D-89): OVERDUE: (ctx, now) => [overdueCondition(now)], */
  CLOSED: () => [inArray(tickets.status, FINISHED_STATUSES)],
  ALL: () => []
};

const loadVisible = async (ctx, ticketId) => {
  const where = visibility(ctx, await scopeOf(ctx));
  const ticket = await ticketRepository.findOne(ctx.tenantId, [eq(tickets.id, ticketId), where].filter(Boolean), {
    with: TICKET_WITH
  });
  if (!ticket) throw notFound("Ticket");
  return ticket;
};

/* Still being worked on: assignment, transfer and property changes */
const assertActive = ticket => {
  if (!ACTIVE_STATUSES.includes(ticket.status))
    throw conflict(`This ticket is ${word(ticket.status)}; reopen it first`);
};

/* Who the caller may assign the ticket to: the category's handlers; a helpdesk manager (or
   admin) also any other employee, themselves included, so a category without handlers yet can
   still be worked. Each with handler: whether they handle the category. */
const assignableOf = async (ctx, handlers) => {
  const isHandler = new Set(handlers.map(h => h.id));
  if (!(await scopeOf(ctx)).manager) return handlers.map(h => ({ ...h, handler: true }));
  const employees = await categoryService.handlerOptions(ctx);
  return [
    ...handlers.map(h => ({ ...h, handler: true })),
    ...employees.filter(e => !isHandler.has(e.id)).map(e => ({ ...e, handler: false }))
  ];
};

const detail = async (ctx, ticketId) => {
  const ticket = await loadVisible(ctx, ticketId);
  const [thread, handlers] = await Promise.all([
    threadOf(ctx, ticket, { forRaiser: false }),
    categoryService.handlersOf(ctx, ticket.categoryId)
  ]);
  return { ...staffTicket(ticket), ...thread, handlers, assignable: await assignableOf(ctx, handlers) };
};

export const queueService = {
  /* The queue: one of the views, plus filters. meta.counts: open tickets per view in the
     caller's scope (whatever the filters); meta.scope: what the caller works. */
  list: async (ctx, query) => {
    const scope = await scopeOf(ctx);
    const where = visibility(ctx, scope);
    const result = await ticketRepository.list(ctx.tenantId, {
      page: query.page,
      limit: query.limit,
      with: TICKET_WITH,
      /* SLA disabled (D-89): the OVERDUE view sorted by asc(tickets.resolutionDueAt) */
      orderBy: [desc(tickets.createdAt)],
      conditions: [where, ...VIEWS[query.view](ctx), ...filterConditions(query)].filter(Boolean)
    });
    const countOf = view => ticketRepository.count(ctx.tenantId, [where, ...VIEWS[view](ctx)].filter(Boolean));
    /* SLA disabled (D-89): overdue was counted too */
    const [mine, unassigned, open] = await Promise.all(["MINE", "UNASSIGNED", "OPEN"].map(countOf));
    return {
      rows: result.rows.map(row => staffTicket(row)),
      meta: { ...result.meta, counts: { mine, unassigned, open }, scope }
    };
  },

  getById: detail,

  /* Priority and type */
  update: async (ctx, ticketId, changes) => {
    const ticket = await loadVisible(ctx, ticketId);
    assertActive(ticket);
    const changed = Object.entries(changes).filter(([key, value]) => ticket[key] !== value);
    if (!changed.length) return detail(ctx, ticketId);
    await transaction(async tx => {
      await ticketRepository.update(
        ctx.tenantId,
        ticketId,
        { ...Object.fromEntries(changed), lastActivityAt: new Date() },
        { dbc: tx }
      );
      for (const [key, value] of changed) {
        await recordEvent(
          ctx,
          ticketId,
          { kind: key === "priority" ? "PRIORITY_CHANGED" : "TYPE_CHANGED", details: { from: ticket[key], to: value } },
          { dbc: tx }
        );
      }
    });
    return detail(ctx, ticketId);
  },

  /* Assign to a handler of the ticket's category ("assign to me" sends one's own id), or
     null to unassign. A helpdesk manager may also assign any employee (assignableOf). */
  assign: async (ctx, ticketId, { assigneeId }) => {
    const ticket = await loadVisible(ctx, ticketId);
    assertActive(ticket);
    if ((ticket.assigneeId ?? null) === assigneeId) return detail(ctx, ticketId);

    let assignee = null;
    if (assigneeId) {
      const handlers = await categoryService.handlersOf(ctx, ticket.categoryId);
      assignee = (await assignableOf(ctx, handlers)).find(h => h.id === assigneeId);
      if (!assignee) {
        throw unprocessable(
          `Only handlers of ${ticket.category.name} can be assigned its tickets. Add them in Helpdesk › Categories first.`
        );
      }
    }
    await transaction(async tx => {
      await ticketRepository.update(
        ctx.tenantId,
        ticketId,
        { assigneeId, assignedAt: assigneeId ? new Date() : null, lastActivityAt: new Date() },
        { dbc: tx }
      );
      await recordEvent(
        ctx,
        ticketId,
        assignee
          ? {
              kind: "ASSIGNED",
              details: { assigneeId, name: fullName(assignee), previousAssigneeId: ticket.assigneeId }
            }
          : { kind: "UNASSIGNED", details: { previousAssigneeId: ticket.assigneeId } },
        { dbc: tx }
      );
    });
    if (assigneeId && assigneeId !== ctx.userId) {
      await publish(HELPDESK_TICKET_ASSIGNED, { tenantId: ctx.tenantId, ticketId, assigneeId });
    }
    return detail(ctx, ticketId);
  },

  /* To another category: its handlers take over (the assignee stays only if they handle it too).
     The note is kept as an internal note. The raiser sees the move. */
  transfer: async (ctx, ticketId, { categoryId, note }) => {
    const ticket = await loadVisible(ctx, ticketId);
    assertActive(ticket);
    if (ticket.categoryId === categoryId) throw unprocessable(`The ticket is already in ${ticket.category.name}`);
    const target = await categoryService.findById(ctx, categoryId);
    if (!target) throw notFound("Helpdesk category");
    if (!target.isEnabled) throw unprocessable(`${target.name} is disabled and takes no tickets`);
    const keepAssignee = ticket.assigneeId && (await categoryService.isHandler(ctx, categoryId, ticket.assigneeId));

    await transaction(async tx => {
      await ticketRepository.update(
        ctx.tenantId,
        ticketId,
        {
          categoryId,
          ...(!keepAssignee && { assigneeId: null, assignedAt: null }),
          lastActivityAt: new Date()
        },
        { dbc: tx }
      );
      await recordEvent(
        ctx,
        ticketId,
        {
          kind: "TRANSFERRED",
          isPublic: true,
          details: {
            fromCategoryId: ticket.categoryId,
            from: ticket.category.name,
            toCategoryId: categoryId,
            to: target.name
          }
        },
        { dbc: tx }
      );
      if (note) {
        await messageRepository.create(
          ctx.tenantId,
          { ticketId, authorId: ctx.userId, isInternal: true, body: `Moved from ${ticket.category.name}: ${note}` },
          { dbc: tx }
        );
      }
    });
    await publish(HELPDESK_TICKET_TRANSFERRED, { tenantId: ctx.tenantId, ticketId, fromCategoryId: ticket.categoryId });
    /* The mover may not handle the new category: they still get the result of what they did */
    const moved = await ticketRepository.findById(ctx.tenantId, ticketId, { with: TICKET_WITH });
    return {
      ...staffTicket(moved),
      ...(await threadOf(ctx, moved, { forRaiser: false })),
      handlers: await categoryService.handlersOf(ctx, categoryId)
    };
  },

  /* IN_PROGRESS, ON_HOLD (waiting on the raiser), RESOLVED (with the
     resolution) or CLOSED. The note is shown to the raiser. */
  setStatus: async (ctx, ticketId, { status, note }) => {
    const ticket = await loadVisible(ctx, ticketId);
    const from = ticket.status;
    if (from === status) throw conflict(`This ticket is already ${word(status)}`);
    if (!NEXT_STATUSES[from].includes(status)) throw conflict(`A ${word(from)} ticket can't be marked ${word(status)}`);
    if (status === "CLOSED" && from !== "RESOLVED" && !note) {
      throw unprocessable("Say why the ticket is closed without being resolved (the raiser sees it)");
    }

    const now = new Date();
    const values = {
      status,
      lastActivityAt: now,
      /* SLA disabled (D-89): on hold paused the clock, and answering stopped the first-response one
      ...(from === "ON_HOLD" && resumedDueTimes(ticket, now)),
      ...(status === "ON_HOLD" && { onHoldSince: now }),
      ...(["ON_HOLD", "RESOLVED"].includes(status) && !ticket.firstRespondedAt && { firstRespondedAt: now }),
      */
      ...(status === "RESOLVED" && { resolvedAt: now, resolvedBy: ctx.userId, resolutionNote: note }),
      ...(status === "CLOSED" && { closedAt: now, closedBy: ctx.userId }),
      ...(from === "RESOLVED" &&
        status === "IN_PROGRESS" && { resolvedAt: null, resolvedBy: null, resolutionNote: null })
    };
    const eventId = await transaction(async tx => {
      const moved = await ticketRepository.transition(ctx.tenantId, ticketId, from, values, { dbc: tx });
      if (!moved) throw conflict(CHANGED);
      const event = await recordEvent(
        ctx,
        ticketId,
        { kind: "STATUS_CHANGED", isPublic: true, details: { from, to: status, ...(note && { note }) } },
        { dbc: tx }
      );
      return event.id;
    });
    await publish(HELPDESK_TICKET_STATUS_CHANGED, { tenantId: ctx.tenantId, ticketId, eventId });
    return detail(ctx, ticketId);
  },

  /* A public reply (the raiser is told; the first one takes an open ticket in progress) or an
     internal note (handlers only) */
  reply: async (ctx, ticketId, { body, internal }) => {
    const ticket = await loadVisible(ctx, ticketId);
    if (!internal && ["CLOSED", "CANCELLED"].includes(ticket.status)) {
      throw conflict(`This ticket is ${word(ticket.status)}; add an internal note instead`);
    }
    const now = new Date();
    const messageId = await transaction(async tx => {
      const message = await messageRepository.create(
        ctx.tenantId,
        { ticketId, authorId: ctx.userId, isInternal: internal, body },
        { dbc: tx }
      );
      if (internal) return message.id;
      const startsWork = ["OPEN", "REOPENED"].includes(ticket.status);
      const moved = await ticketRepository.transition(
        ctx.tenantId,
        ticketId,
        ticket.status,
        {
          lastActivityAt: now,
          /* SLA disabled (D-89): ...(!ticket.firstRespondedAt && { firstRespondedAt: now }), */
          ...(startsWork && { status: "IN_PROGRESS" })
        },
        { dbc: tx }
      );
      if (!moved) throw conflict(CHANGED);
      if (startsWork) {
        await recordEvent(
          ctx,
          ticketId,
          { kind: "STATUS_CHANGED", isPublic: true, details: { from: ticket.status, to: "IN_PROGRESS", auto: true } },
          { dbc: tx }
        );
      }
      return message.id;
    });
    if (!internal) await publish(HELPDESK_TICKET_REPLIED, { tenantId: ctx.tenantId, ticketId, messageId });
    return detail(ctx, ticketId);
  },

  /* For the attachments service */
  loadVisible
};
