import { createRouter } from "../../common/http/router.js";
import { profileRoutes } from "./profile/index.js";
import { learningRoutes } from "./learning/index.js";
import { feesRoutes } from "./fees/index.js";
import { portalHomeworkRoutes } from "./homework/index.js";
import { portalBehaviourRoutes } from "./behaviour/index.js";
import { portalDiaryRoutes } from "./diary/index.js";
import { portalCertificateRoutes } from "./certificates/index.js";
import { portalLeaveRoutes } from "./leave-requests/index.js";
import { portalHelpdeskRoutes } from "./helpdesk/index.js";
import { portalPrivacyRoutes } from "./privacy/index.js";
import { inboxRoutes } from "../communication/notifications/index.js";

/* Portal module (self-service), mounted at /api/v1/me */
const router = createRouter();

router.use("/", learningRoutes);
router.use("/", feesRoutes);
router.use("/", portalHomeworkRoutes);
router.use("/", portalBehaviourRoutes);
router.use("/", portalDiaryRoutes);
router.use("/", portalCertificateRoutes);
router.use("/", portalLeaveRoutes);
router.use("/helpdesk", portalHelpdeskRoutes);
router.use("/", portalPrivacyRoutes);
router.use("/", inboxRoutes);
router.use("/", profileRoutes);

export default router;
