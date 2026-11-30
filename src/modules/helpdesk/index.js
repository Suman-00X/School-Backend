import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import { categoryRoutes } from "./categories/index.js";
import { TICKET_PERMISSIONS, employeeTicketRoutes, ticketRoutes } from "./tickets/index.js";
import { reportRoutes } from "./reports/index.js";
import { faqRoutes, readerFaqRoutes } from "./faqs/index.js";

/* Helpdesk module (queries, requests, complaints, grievances, suggestions), mounted at
   /api/v1/helpdesk. Students and parents raise theirs in the portal (/api/v1/me/helpdesk). */
const router = createRouter();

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
