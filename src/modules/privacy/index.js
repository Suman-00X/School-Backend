import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import privacySettingsRoutes from "./settings/routes/privacySettings.routes.js";
import retentionRoutes from "./retention/routes/retention.routes.js";
import { erasureRouter, statutoryRecordRouter } from "./erasure/routes/erasure.routes.js";
import noticeRoutes from "./notices/routes/notice.routes.js";
import consentRoutes from "./consents/routes/consent.routes.js";
/* consents/index.js adds the admission form's consents to every admission (addAdmissionStep) */
import "./consents/index.js";

/* Privacy module, mounted at /api/v1/privacy: the retention schedule and its purges, erasure of
   a person and the statutory records kept of them, the privacy notice, consents. Families and
   staff reach their side through the portal (/api/v1/me/privacy). */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("privacy"));

router.use("/settings", privacySettingsRoutes);
router.use("/retention", retentionRoutes);
router.use("/erasures", erasureRouter);
router.use("/statutory-records", statutoryRecordRouter);
router.use("/notices", noticeRoutes);
router.use("/consents", consentRoutes);

export default router;
