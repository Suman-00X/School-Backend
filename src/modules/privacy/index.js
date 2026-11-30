import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import { privacySettingsRoutes } from "./settings/index.js";
import { retentionRoutes } from "./retention/index.js";

/* Privacy module, mounted at /api/v1/privacy: the retention schedule and its purges */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("privacy"));

router.use("/settings", privacySettingsRoutes);
router.use("/retention", retentionRoutes);

export default router;
