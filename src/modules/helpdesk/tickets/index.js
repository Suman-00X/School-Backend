/* helpdesk/tickets: queries, requests, complaints, grievances and suggestions; the raiser's
   own tickets, the handlers' queue, the conversation, timeline and attachments */
import { TICKET_PERMISSIONS } from "./permissions/ticket.permissions.js";
import { myTicketRoutes } from "./routes/myTicket.routes.js";

export { default as ticketRoutes } from "./routes/ticket.routes.js";
export { myTicketRoutes } from "./routes/myTicket.routes.js";
export { TICKET_PERMISSIONS } from "./permissions/ticket.permissions.js";
/* /helpdesk/me: every employee's own tickets */
export const employeeTicketRoutes = myTicketRoutes(TICKET_PERMISSIONS.raise, { staff: true });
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
