import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import importRoutes from "./imports/routes/import.routes.js";
import settingsRoutes from "./settings/routes/settings.routes.js";
import auditLogRoutes from "./audit-logs/routes/auditLog.routes.js";
import accessRoutes from "./access/routes/access.routes.js";

/* Administration module, mounted at /api/v1/administration */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("administration"));

router.use("/imports", importRoutes);
router.use("/settings", settingsRoutes);
router.use("/audit-logs", auditLogRoutes);
router.use("/access", accessRoutes);

export default router;
