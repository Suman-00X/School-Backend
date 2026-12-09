import { fileService } from "../../../files/documents/index.js";
import {
  ACTIVE_STATUSES,
  FINISHED_STATUSES,
  NEXT_STATUSES,
  REOPEN_WINDOW_DAYS
} from "../../shared/constants/helpdesk.constants.js";
/* SLA disabled (D-89): import { slaOf } from "../../shared/utils/sla.util.js"; */
import { addHours } from "../../shared/utils/time.util.js";
import { eventRepository, messageRepository } from "../repositories/ticket.repository.js";

/* How a ticket is shown: to the raiser, or to handlers and managers. Anonymous tickets never
   carry the raiser's identity to handlers: not the raiser, their id or group, nor who wrote
   the raiser's replies, did the raiser's actions or uploaded the raiser's files. */

const PERSON = { columns: { id: true, firstName: true, lastName: true, role: true } };

export const TICKET_WITH = {
  category: { columns: { id: true, name: true, allowAnonymous: true, isEnabled: true } },
  student: {
    columns: { id: true, admissionNumber: true },
    with: { user: { columns: { firstName: true, lastName: true } } }
  },
  raiser: PERSON,
  assignee: PERSON,
  resolver: PERSON
};

export const OWNER = { TICKET: "HELPDESK_TICKET", MESSAGE: "HELPDESK_MESSAGE" };

/* Staff names as the raiser sees them */
const nameOf = person => person && { firstName: person.firstName, lastName: person.lastName };

/* Never who uploaded it (that would name an anonymous raiser) */
const fileView = ({ id, fileName, contentType, size, createdAt }) => ({ id, fileName, contentType, size, createdAt });
const filesOf = async (ctx, ownerType, ownerId) => (await fileService.forOwner(ctx, ownerType, ownerId)).map(fileView);

const reopenUntil = ticket =>
  ticket.status === "RESOLVED" && ticket.resolvedAt ? addHours(ticket.resolvedAt, REOPEN_WINDOW_DAYS * 24) : null;

/* What the raiser may do now */
export const raiserActions = (ticket, now = new Date()) => {
  const until = reopenUntil(ticket);
  return {
    canReply: ACTIVE_STATUSES.includes(ticket.status),
    canWithdraw: ACTIVE_STATUSES.includes(ticket.status),
    canReopen: Boolean(until && until > now),
    reopenUntil: until,
    canRate: ["RESOLVED", "CLOSED"].includes(ticket.status) && ticket.rating === null
  };
};

/* The raiser's view: their own ticket, without the SLA, the assignee's id or internal details */
export const raiserTicket = (ticket, now = new Date()) => ({
  id: ticket.id,
  ticketNumber: ticket.ticketNumber,
  type: ticket.type,
  categoryId: ticket.categoryId,
  category: ticket.category && { id: ticket.category.id, name: ticket.category.name },
  subject: ticket.subject,
  description: ticket.description,
  priority: ticket.priority,
  status: ticket.status,
  isAnonymous: ticket.isAnonymous,
  studentId: ticket.studentId,
  student: ticket.student ?? null,
  assignee: nameOf(ticket.assignee),
  /* SLA disabled (D-89): firstRespondedAt: ticket.firstRespondedAt, */
  resolvedAt: ticket.resolvedAt,
  resolutionNote: ticket.resolutionNote,
  resolver: nameOf(ticket.resolver),
  closedAt: ticket.closedAt,
  reopenCount: ticket.reopenCount,
  cancelledAt: ticket.cancelledAt,
  cancelReason: ticket.cancelReason,
  rating: ticket.rating,
  ratingComment: ticket.ratingComment,
  ratedAt: ticket.ratedAt,
  lastActivityAt: ticket.lastActivityAt,
  createdAt: ticket.createdAt,
  updatedAt: ticket.updatedAt,
  ...raiserActions(ticket, now)
});

/* SLA disabled (D-89): columns kept in the table, never returned */
const SLA_COLUMNS = ["firstResponseDueAt", "resolutionDueAt", "firstRespondedAt", "onHoldSince"];
/* Never returned: the hash of an anonymous raiser's follow-up token (AUD-141) */
const HIDDEN_COLUMNS = [...SLA_COLUMNS, "reporterTokenHash"];

/* The handlers' view: everything but an anonymous raiser's identity */
export const staffTicket = ticket => {
  const hidden = ticket.isAnonymous;
  const shown = Object.fromEntries(Object.entries(ticket).filter(([key]) => !HIDDEN_COLUMNS.includes(key)));
  return {
    ...shown,
    raisedBy: hidden ? null : ticket.raisedBy,
    raiser: hidden ? null : (ticket.raiser ?? null),
    raiserGroup: hidden ? null : ticket.raiserGroup,
    /* SLA disabled (D-89): sla: slaOf(ticket, now), */
    nextStatuses: NEXT_STATUSES[ticket.status],
    isFinished: FINISHED_STATUSES.includes(ticket.status)
  };
};

/* The conversation and timeline. Raiser: public replies and public events only. */
export const threadOf = async (ctx, ticket, { forRaiser }) => {
  const [messages, events, attachments] = await Promise.all([
    messageRepository.ofTicket(ctx.tenantId, ticket.id, { internal: !forRaiser, with: { author: PERSON } }),
    eventRepository.ofTicket(ctx.tenantId, ticket.id, { publicOnly: forRaiser, with: { actor: PERSON } }),
    filesOf(ctx, OWNER.TICKET, ticket.id)
  ]);
  const files = await Promise.all(messages.map(m => filesOf(ctx, OWNER.MESSAGE, m.id)));
  const hideRaiser = !forRaiser && ticket.isAnonymous;

  return {
    attachments,
    messages: messages.map((m, index) => {
      if (forRaiser) {
        return {
          id: m.id,
          body: m.body,
          byRaiser: m.byRaiser,
          author: m.byRaiser ? null : nameOf(m.author),
          createdAt: m.createdAt,
          attachments: files[index]
        };
      }
      const anonymous = hideRaiser && m.byRaiser;
      return {
        ...m,
        authorId: anonymous ? null : m.authorId,
        author: anonymous ? null : m.author,
        attachments: files[index]
      };
    }),
    timeline: events.map(e => {
      if (forRaiser) {
        return {
          id: e.id,
          kind: e.kind,
          byRaiser: e.byRaiser,
          actor: e.byRaiser ? null : nameOf(e.actor),
          details: e.details,
          createdAt: e.createdAt
        };
      }
      const anonymous = hideRaiser && e.byRaiser;
      return { ...e, actorId: anonymous ? null : e.actorId, actor: anonymous ? null : e.actor };
    })
  };
};
