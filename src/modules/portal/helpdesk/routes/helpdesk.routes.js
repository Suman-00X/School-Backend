import { createRouter } from "../../../../common/http/router.js";
import { readerFaqRoutes } from "../../../helpdesk/faqs/index.js";
import { myTicketRoutes } from "../../../helpdesk/tickets/index.js";
import { PORTAL_HELPDESK_PERMISSIONS as can } from "../permissions/helpdesk.permissions.js";

/* /api/v1/me/helpdesk: a student's or parent's own tickets and the FAQs for them (the helpdesk
   module's raiser routes, under the portal permission). Not tied to the academic year. */
const router = createRouter();

router.use("/", myTicketRoutes(can.raise));
router.use("/", readerFaqRoutes(can.raise));

export default router;
