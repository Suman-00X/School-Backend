import { z } from "../../../../common/validation/zod.js";
import { id, idParams, listQuery, optionalText, patchBody, text } from "../../../../common/validation/schemas.js";
import { TICKET_PRIORITIES, TICKET_STATUSES, TICKET_TYPES } from "../../shared/constants/helpdesk.constants.js";

/* The queue's views (the usual helpdesk views "Assigned to me", "Unassigned"…) */
/* SLA disabled (D-89): "OVERDUE" was a view too */
export const QUEUE_VIEWS = ["MINE", "UNASSIGNED", "OPEN", "CLOSED", "ALL"];

/* Filters shared by the queue and the raiser's own list. q: number, subject or description. */
export const ticketFilters = {
  status: z.enum(TICKET_STATUSES).optional(),
  type: z.enum(TICKET_TYPES).optional(),
  categoryId: id().optional(),
  q: z.string().trim().max(100).optional()
};

/* What a raiser sends (the staff app's /helpdesk/me and the portal) */
export const ticketRaise = z.object({
  categoryId: id(),
  type: z.enum(TICKET_TYPES),
  priority: z.enum(TICKET_PRIORITIES).default("MEDIUM"),
  subject: text(150),
  description: text(5000),
  /* The student it is about: a parent's own child (a student's tickets are about themselves) */
  studentId: id().optional(),
  /* Only in categories that allow it */
  isAnonymous: z.boolean().default(false)
});

export const ticketReply = z.object({ body: text(5000) });
export const ticketReopening = z.object({ reason: text(2000) });
export const ticketRating = z.object({ rating: z.number().int().min(1).max(5), comment: optionalText(1000) });
export const ticketWithdrawal = z.object({ reason: optionalText(500) });
/* Multipart field next to the file: the reply it belongs to (else the ticket itself) */
export const ticketAttachment = z.object({ messageId: id().optional() });

const params = idParams("ticketId");

/* Handler moves: RESOLVED needs the resolution, ON_HOLD what is needed from the raiser */
const NOTE_REQUIRED = { ON_HOLD: "Tell the raiser what you need from them", RESOLVED: "Say how it was resolved" };

export const ticketValidators = {
  list: {
    query: listQuery({
      view: z.enum(QUEUE_VIEWS).default("ALL"),
      priority: z.enum(TICKET_PRIORITIES).optional(),
      ...ticketFilters
    })
  },
  getById: { params },
  update: {
    params,
    body: patchBody(z.object({ priority: z.enum(TICKET_PRIORITIES), type: z.enum(TICKET_TYPES) }))
  },
  assign: { params, body: z.object({ assigneeId: id().nullable() }) },
  transfer: { params, body: z.object({ categoryId: id(), note: optionalText(2000) }) },
  setStatus: {
    params,
    body: z
      .object({ status: z.enum(["IN_PROGRESS", "ON_HOLD", "RESOLVED", "CLOSED"]), note: optionalText(5000) })
      .superRefine((body, ctx) => {
        if (NOTE_REQUIRED[body.status] && !body.note) {
          ctx.addIssue({
            code: "custom",
            path: ["note"],
            message: `is required: ${NOTE_REQUIRED[body.status].toLowerCase()}`
          });
        }
      })
  },
  reply: { params, body: ticketReply.extend({ internal: z.boolean().default(false) }) },
  attachmentParams: { params },
  attachmentBody: { body: ticketAttachment },
  attachment: {
    params: idParams("ticketId").extend({ fileId: z.string().regex(/^[a-f0-9]{24}$/, "must be a valid id") })
  }
};

/* The raiser's own tickets (reused by the portal) */
export const myTicketValidators = {
  list: { query: listQuery(ticketFilters) },
  raise: { body: ticketRaise },
  getById: { params },
  reply: { params, body: ticketReply },
  reopen: { params, body: ticketReopening },
  rate: { params, body: ticketRating },
  withdraw: { params, body: ticketWithdrawal },
  attachmentParams: { params },
  attachmentBody: { body: ticketAttachment },
  attachment: ticketValidators.attachment,
  students: {
    query: z.object({
      q: z.string().trim().max(60).optional(),
      limit: z.coerce.number().int().min(1).max(50).default(20)
    })
  }
};
