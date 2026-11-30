import { asc, eq, lt } from "drizzle-orm";
import { db } from "../../../../common/database/postgres.js";
import { createRepository } from "../../../../common/database/repository.js";
import {
  helpdeskTicketEvents as events,
  helpdeskTicketMessages as messages,
  helpdeskTickets as tickets
} from "../models/ticket.schema.js";

const base = createRepository({ table: tickets, queryKey: "helpdeskTickets" });

/* SLA disabled (D-89): past a due time while the clock ran (ON_HOLD paused it)
export const overdueCondition = (now = new Date()) =>
  and(
    inArray(tickets.status, RUNNING_STATUSES),
    or(lt(tickets.resolutionDueAt, now), and(isNull(tickets.firstRespondedAt), lt(tickets.firstResponseDueAt, now)))
  );
*/

export const ticketRepository = {
  ...base,

  /* Moves a ticket on only from the status it was read in: a second change racing it finds
     nothing to change */
  transition: (tenantId, id, from, values, { dbc } = {}) =>
    base.update(tenantId, id, values, { dbc, conditions: [eq(tickets.status, from)] }),

  /* Row lock for the rest of the transaction */
  lockById: async (tenantId, id, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(tickets)
      .where(base.where(tenantId, eq(tickets.id, id)))
      .for("update");
    return row ?? null;
  },

  /* Resolved before `before`: due to close by themselves */
  closeResolvedBefore: (tenantId, before, { dbc = db } = {}) =>
    dbc
      .update(tickets)
      .set({ status: "CLOSED", closedAt: new Date(), closedBy: null, lastActivityAt: new Date() })
      .where(base.where(tenantId, eq(tickets.status, "RESOLVED"), lt(tickets.resolvedAt, before)))
      .returning({ id: tickets.id, ticketNumber: tickets.ticketNumber })
};

const messageBase = createRepository({
  table: messages,
  queryKey: "helpdeskTicketMessages",
  orderBy: [asc(messages.createdAt)]
});

export const messageRepository = {
  ...messageBase,

  /* A ticket's conversation, oldest first; internal notes only when asked */
  ofTicket: (tenantId, ticketId, { internal, with: relations }) =>
    messageBase.findMany(tenantId, {
      conditions: [eq(messages.ticketId, ticketId), internal ? undefined : eq(messages.isInternal, false)].filter(
        Boolean
      ),
      with: relations
    })
};

const eventBase = createRepository({
  table: events,
  queryKey: "helpdeskTicketEvents",
  orderBy: [asc(events.createdAt)]
});

export const eventRepository = {
  ...eventBase,

  /* A ticket's timeline, oldest first; only the public part when asked */
  ofTicket: (tenantId, ticketId, { publicOnly, with: relations }) =>
    eventBase.findMany(tenantId, {
      conditions: [eq(events.ticketId, ticketId), publicOnly ? eq(events.isPublic, true) : undefined].filter(Boolean),
      with: relations
    })
};
