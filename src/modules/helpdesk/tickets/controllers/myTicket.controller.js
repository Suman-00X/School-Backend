import { created, ok, paginated } from "../../../../common/http/responses.js";
import { categoryService } from "../../categories/index.js";
import { raiserService } from "../../shared/services/raiser.service.js";
import { attachmentService } from "../services/attachment.service.js";
import { ticketService } from "../services/ticket.service.js";

/* An anonymous raiser's own writes stay out of the audit trail: an entry there would name
   them to whoever reads the log */
const keepAnonymous = (res, ticket) => {
  if (ticket.isAnonymous) res.locals.skipAudit = true;
  return ticket;
};

/* The raiser's own tickets: /api/v1/helpdesk/me (employees) and /api/v1/me/helpdesk (portal) */
export const myTicketController = {
  categories: async (req, res) =>
    ok(res, await categoryService.raisable(req.context), "Helpdesk categories retrieved successfully"),

  students: async (req, res) =>
    ok(res, await raiserService.pickableStudents(req.context, req.query), "Students retrieved successfully"),

  list: async (req, res) =>
    paginated(res, await ticketService.listOwn(req.context, req.query), "Your tickets retrieved successfully"),

  raise: async (req, res) => {
    const ticket = keepAnonymous(res, await ticketService.raise(req.context, req.body));
    return created(
      res,
      ticket,
      `Ticket ${ticket.ticketNumber} raised; the ${ticket.category.name} team will reply here`
    );
  },

  getById: async (req, res) =>
    ok(res, await ticketService.getOwn(req.context, req.params.ticketId), "Ticket retrieved successfully"),

  reply: async (req, res) =>
    created(
      res,
      keepAnonymous(res, await ticketService.replyOwn(req.context, req.params.ticketId, req.body)),
      "Reply sent"
    ),

  reopen: async (req, res) =>
    ok(
      res,
      keepAnonymous(res, await ticketService.reopen(req.context, req.params.ticketId, req.body)),
      "Ticket reopened; the team will look at it again"
    ),

  rate: async (req, res) =>
    ok(
      res,
      keepAnonymous(res, await ticketService.rate(req.context, req.params.ticketId, req.body)),
      "Thank you for your feedback"
    ),

  withdraw: async (req, res) =>
    ok(
      res,
      keepAnonymous(res, await ticketService.withdraw(req.context, req.params.ticketId, req.body)),
      "Ticket withdrawn"
    ),

  addAttachment: async (req, res) => {
    const { attachment, isAnonymous } = await attachmentService.addOwn(
      req.context,
      req.params.ticketId,
      req.body,
      req.file
    );
    keepAnonymous(res, { isAnonymous });
    return created(res, attachment, "File attached");
  },

  attachmentUrl: async (req, res) =>
    ok(
      res,
      await attachmentService.ownUrl(req.context, req.params.ticketId, req.params.fileId),
      "Download link created"
    )
};
