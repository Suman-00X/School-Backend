import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import categoryRoutes from "./categories/routes/category.routes.js";
import { TICKET_PERMISSIONS } from "./tickets/index.js";
import ticketRoutes from "./tickets/routes/ticket.routes.js";
import { myTicketRoutes } from "./tickets/routes/myTicket.routes.js";
import reportRoutes from "./reports/routes/report.routes.js";
import faqRoutes, { readerFaqRoutes } from "./faqs/routes/faq.routes.js";

/* Helpdesk module (queries, requests, complaints, grievances, suggestions), mounted at
   /api/v1/helpdesk. Students and parents raise theirs in the portal (/api/v1/me/helpdesk). */
const router = createRouter();

/* /helpdesk/me: every employee's own tickets */
const employeeTicketRoutes = myTicketRoutes(TICKET_PERMISSIONS.raise, { staff: true });

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("helpdesk"));

router.use("/categories", categoryRoutes);
router.use("/tickets", ticketRoutes);
router.use("/reports", reportRoutes);
router.use("/faqs", faqRoutes);

/* Every employee's own tickets and the FAQs: /helpdesk/me/categories, /tickets, /faqs… */
router.use("/me", employeeTicketRoutes);
router.use("/me", readerFaqRoutes(TICKET_PERMISSIONS.raise));

export default router;

/* The raiser's routes (own tickets, published FAQs), mounted by the portal under its permission */
export { myTicketRoutes, readerFaqRoutes };
