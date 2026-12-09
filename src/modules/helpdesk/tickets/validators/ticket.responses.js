import { z } from "../../../../common/validation/zod.js";
import { listMeta, named, wire } from "../../../../common/openapi/responses.js";
import {
  EVENT_KINDS,
  RAISER_GROUPS,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_TYPES
} from "../../shared/constants/helpdesk.constants.js";

/* What the helpdesk ticket routes answer (AUD-174): the handlers' queue at
   /api/v1/helpdesk/tickets, and the raiser's own tickets at /api/v1/helpdesk/me (employees)
   and /api/v1/me/helpdesk (students and parents). The raiser never gets internal notes, private
   events, ids of staff or the queue's fields; handlers never get an anonymous raiser's identity. */

const person = () => z.object({ id: wire.id(), firstName: z.string(), lastName: z.string(), role: z.string() });
/* Staff as the raiser sees them: names only */
const name = () => z.object({ firstName: z.string(), lastName: z.string() });

export const HelpdeskPerson = named("HelpdeskPerson", person());

/* A file on a ticket or a reply; never who uploaded it */
export const HelpdeskAttachment = named(
  "HelpdeskAttachment",
  z.object({
    id: wire.objectId(),
    fileName: z.string(),
    contentType: z.string(),
    /* Bytes */
    size: z.number().int(),
    createdAt: wire.dateTime()
  })
);

export const HelpdeskAttachmentLink = named(
  "HelpdeskAttachmentLink",
  z.object({
    /* Signed, short-lived download URL */
    url: z.string(),
    fileName: z.string(),
    contentType: z.string(),
    expiresAt: wire.dateTime()
  })
);

const ticketStudent = () =>
  z
    .object({ id: wire.id(), admissionNumber: z.string(), user: name() })
    .nullable()
    .describe("The student it is about (null on anonymous tickets)");

/* Per kind: from/to (status, priority, type), note, auto, name (assignee), rating, days... */
export const HelpdeskTimelineDetails = named(
  "HelpdeskTimelineDetails",
  z.object({
    from: z.string().optional(),
    to: z.string().optional(),
    note: z.string().optional(),
    /* Changed by the system (a reply moved the status) */
    auto: z.boolean().optional(),
    name: z.string().optional(),
    rating: z.number().int().optional(),
    days: z.number().int().optional()
  })
);

const ticketFields = {
  id: wire.id(),
  /* HD-0001 */
  ticketNumber: z.string(),
  type: z.enum(TICKET_TYPES),
  categoryId: wire.id(),
  subject: z.string(),
  description: z.string(),
  priority: z.enum(TICKET_PRIORITIES),
  status: z.enum(TICKET_STATUSES),
  isAnonymous: z.boolean(),
  studentId: wire.id().nullable(),
  student: ticketStudent(),
  resolvedAt: wire.dateTime().nullable(),
  resolutionNote: z.string().nullable(),
  closedAt: wire.dateTime().nullable(),
  reopenCount: z.number().int(),
  /* Withdrawn by the raiser */
  cancelledAt: wire.dateTime().nullable(),
  cancelReason: z.string().nullable(),
  /* The raiser's satisfaction, 1-5 */
  rating: z.number().int().nullable(),
  ratingComment: z.string().nullable(),
  ratedAt: wire.dateTime().nullable(),
  /* Last reply or change */
  lastActivityAt: wire.dateTime(),
  createdAt: wire.dateTime(),
  updatedAt: wire.dateTime()
};

/* ---- The raiser's view ---- */

export const HelpdeskMyTicket = named(
  "HelpdeskMyTicket",
  z.object({
    ...ticketFields,
    category: z.object({ id: wire.id(), name: z.string() }),
    assignee: name().nullable(),
    resolver: name().nullable(),
    canReply: z.boolean(),
    canWithdraw: z.boolean(),
    canReopen: z.boolean(),
    /* While resolved: the end of the reopen window */
    reopenUntil: wire.dateTime().nullable(),
    canRate: z.boolean(),
    reporterToken: z
      .string()
      .optional()
      .describe(
        "Anonymous tickets (AUD-141): the follow-up token, returned once (on the raise, or in the list for a ticket raised before it existed). Keep it and send it back in the X-Helpdesk-Follow-Up header: the ticket stores no raiser"
      )
  })
);

/* Public replies only; author null on the raiser's own */
export const HelpdeskMyMessage = named(
  "HelpdeskMyMessage",
  z.object({
    id: wire.id(),
    body: z.string(),
    byRaiser: z.boolean(),
    author: name().nullable(),
    createdAt: wire.dateTime(),
    attachments: z.array(HelpdeskAttachment)
  })
);

/* Public events only; actor null on the raiser's own and the system's */
export const HelpdeskMyEvent = named(
  "HelpdeskMyEvent",
  z.object({
    id: wire.id(),
    kind: z.enum(EVENT_KINDS),
    byRaiser: z.boolean(),
    actor: name().nullable(),
    details: HelpdeskTimelineDetails,
    createdAt: wire.dateTime()
  })
);

export const HelpdeskMyTicketDetail = named(
  "HelpdeskMyTicketDetail",
  HelpdeskMyTicket.extend({
    /* Files on the ticket itself */
    attachments: z.array(HelpdeskAttachment),
    messages: z.array(HelpdeskMyMessage),
    timeline: z.array(HelpdeskMyEvent)
  })
);

/* ---- The handlers' view ---- */

export const HelpdeskTicket = named(
  "HelpdeskTicket",
  z.object({
    ...ticketFields,
    tenantId: wire.id(),
    isActive: z.boolean(),
    /* null on anonymous tickets */
    raisedBy: wire.id().nullable(),
    raiser: HelpdeskPerson.nullable().describe("null on anonymous tickets"),
    raiserGroup: z.enum(RAISER_GROUPS).nullable().describe("null on anonymous tickets"),
    category: z.object({ id: wire.id(), name: z.string(), allowAnonymous: z.boolean(), isEnabled: z.boolean() }),
    assigneeId: wire.id().nullable(),
    assignee: HelpdeskPerson.nullable(),
    assignedAt: wire.dateTime().nullable(),
    resolvedBy: wire.id().nullable(),
    resolver: HelpdeskPerson.nullable(),
    /* null with closedAt: closed by itself after the reopen window */
    closedBy: wire.id().nullable(),
    nextStatuses: z
      .array(z.enum(["IN_PROGRESS", "ON_HOLD", "RESOLVED", "CLOSED"]))
      .describe("Where a handler may move it from its status (PUT …/status)"),
    isFinished: z.boolean()
  })
);

/* Replies and internal notes; author hidden on an anonymous raiser's */
export const HelpdeskMessage = named(
  "HelpdeskMessage",
  z.object({
    id: wire.id(),
    ticketId: wire.id(),
    authorId: wire.id().nullable(),
    author: HelpdeskPerson.nullable(),
    byRaiser: z.boolean(),
    /* A note the raiser never sees */
    isInternal: z.boolean(),
    body: z.string(),
    createdAt: wire.dateTime(),
    attachments: z.array(HelpdeskAttachment)
  })
);

export const HelpdeskEvent = named(
  "HelpdeskEvent",
  z.object({
    id: wire.id(),
    ticketId: wire.id(),
    kind: z.enum(EVENT_KINDS),
    /* null: the system, or an anonymous raiser */
    actorId: wire.id().nullable(),
    actor: HelpdeskPerson.nullable(),
    byRaiser: z.boolean(),
    /* Shown to the raiser too */
    isPublic: z.boolean(),
    details: HelpdeskTimelineDetails,
    createdAt: wire.dateTime()
  })
);

export const HelpdeskTicketDetail = named(
  "HelpdeskTicketDetail",
  HelpdeskTicket.extend({
    attachments: z.array(HelpdeskAttachment),
    messages: z.array(HelpdeskMessage),
    timeline: z.array(HelpdeskEvent),
    /* The category's handlers */
    handlers: z.array(HelpdeskPerson),
    assignable: z
      .array(HelpdeskPerson.extend({ handler: z.boolean().describe("Handles the ticket's category") }))
      .optional()
      .describe("Who the caller may assign it to (a helpdesk manager: any employee). Absent in the transfer answer")
  })
);

export const HelpdeskQueueMeta = named(
  "HelpdeskQueueMeta",
  listMeta.extend({
    /* Open tickets per view in the caller's scope, whatever the filters */
    counts: z.object({ mine: z.number().int(), unassigned: z.number().int(), open: z.number().int() }),
    /* What the caller works: every ticket (manager) or these categories plus tickets assigned to them */
    scope: z.object({ manager: z.boolean(), categoryIds: z.array(wire.id()) })
  })
);

/* ---- Raising ---- */

export const HelpdeskRaisableCategory = named(
  "HelpdeskRaisableCategory",
  z.object({ id: wire.id(), name: z.string(), description: z.string().nullable(), allowAnonymous: z.boolean() })
);

export const HelpdeskPickableStudent = named(
  "HelpdeskPickableStudent",
  z.object({
    id: wire.id(),
    admissionNumber: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    /* "Class 6-A" */
    section: z.string()
  })
);

export const ticketResponses = {
  queue: z.array(HelpdeskTicket),
  queueMeta: HelpdeskQueueMeta,
  detail: HelpdeskTicketDetail,
  mine: z.array(HelpdeskMyTicket),
  myDetail: HelpdeskMyTicketDetail,
  attachment: HelpdeskAttachment,
  link: HelpdeskAttachmentLink,
  categories: z.array(HelpdeskRaisableCategory),
  students: z.array(HelpdeskPickableStudent)
};
