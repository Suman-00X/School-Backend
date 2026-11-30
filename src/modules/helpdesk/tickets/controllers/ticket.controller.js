import { created, ok, paginated } from "../../../../common/http/responses.js";
import { TICKET_STATUS_LABELS } from "../../shared/constants/helpdesk.constants.js";
import { attachmentService } from "../services/attachment.service.js";
import { queueService } from "../services/queue.service.js";

const STATUS_MESSAGES = {
  IN_PROGRESS: "Ticket marked in progress",
  ON_HOLD: "Ticket on hold; the raiser is asked for what you need",
  RESOLVED: "Ticket resolved; the raiser is told and can reopen it within 7 days",
  CLOSED: "Ticket closed"
};

const fullName = person => `${person.firstName} ${person.lastName}`.trim();

/* The handlers' queue: /api/v1/helpdesk/tickets */
export const ticketController = {
  list: async (req, res) =>
    paginated(res, await queueService.list(req.context, req.query), "Tickets retrieved successfully"),

  getById: async (req, res) =>
    ok(res, await queueService.getById(req.context, req.params.ticketId), "Ticket retrieved successfully"),

  update: async (req, res) =>
    ok(res, await queueService.update(req.context, req.params.ticketId, req.body), "Ticket updated successfully"),

  assign: async (req, res) => {
    const ticket = await queueService.assign(req.context, req.params.ticketId, req.body);
    const message = !ticket.assignee
      ? "Ticket unassigned"
      : ticket.assigneeId === req.context.userId
        ? "Ticket assigned to you"
        : `Ticket assigned to ${fullName(ticket.assignee)}`;
    return ok(res, ticket, message);
  },

  transfer: async (req, res) => {
    const ticket = await queueService.transfer(req.context, req.params.ticketId, req.body);
    return ok(res, ticket, `Ticket moved to ${ticket.category.name}; its handlers are told`);
  },

  setStatus: async (req, res) => {
    const ticket = await queueService.setStatus(req.context, req.params.ticketId, req.body);
    return ok(
      res,
      ticket,
      STATUS_MESSAGES[ticket.status] ?? `Ticket marked ${TICKET_STATUS_LABELS[ticket.status].toLowerCase()}`
    );
  },

  reply: async (req, res) =>
    created(
      res,
      await queueService.reply(req.context, req.params.ticketId, req.body),
      req.body.internal ? "Internal note added; the raiser does not see it" : "Reply sent to the raiser"
    ),

  addAttachment: async (req, res) =>
    created(
      res,
      await attachmentService.addAsHandler(req.context, req.params.ticketId, req.body, req.file),
      "File attached"
    ),

  attachmentUrl: async (req, res) =>
    ok(
      res,
      await attachmentService.handlerUrl(req.context, req.params.ticketId, req.params.fileId),
      "Download link created"
    )
};
