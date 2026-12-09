/* helpdesk/tickets: queries, requests, complaints, grievances and suggestions; the raiser's
   own tickets, the handlers' queue, the conversation, timeline and attachments */
export { TICKET_PERMISSIONS } from "./permissions/ticket.permissions.js";
export {
  HELPDESK_TICKET_ASSIGNED,
  HELPDESK_TICKET_RAISED,
  HELPDESK_TICKET_REOPENED,
  HELPDESK_TICKET_REPLIED,
  HELPDESK_TICKET_STATUS_CHANGED,
  HELPDESK_TICKET_TRANSFERRED,
  HELPDESK_TICKET_WITHDRAWN,
  ticketService
} from "./services/ticket.service.js";
export { helpdeskTickets } from "./models/ticket.schema.js";
/* The handlers' queue (the home page counts its unassigned tickets) */
export { queueService } from "./services/queue.service.js";
