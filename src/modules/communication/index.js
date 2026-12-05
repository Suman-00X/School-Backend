import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import announcementRoutes from "./announcements/routes/announcement.routes.js";
import { inboxRoutes, messageRoutes } from "./notifications/routes/notification.routes.js";
import { messagingRoutes, messagingWebhookRoutes } from "./messaging/routes/messaging.routes.js";
/* The SMS and WhatsApp sender jobs (communication/messaging registers them) */
import "./messaging/jobs/messaging.job.js";

/* Communication module, mounted at /api/v1/communication.
   The personal inbox is mounted by the portal at /api/v1/me/notifications. */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("communication"));

router.use("/announcements", announcementRoutes);
router.use("/messages", messageRoutes);
router.use("/messaging", messagingRoutes);

export default router;

/* Mounted elsewhere: the personal inbox (portal, /api/v1/me/notifications) and the delivery
   receipt webhook (src/routes.js, before authentication) */
export { inboxRoutes, messagingWebhookRoutes };
