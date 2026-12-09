import { createRouter } from "../../common/http/router.js";
import profileRoutes from "./profile/routes/profile.routes.js";
import learningRoutes from "./learning/routes/learning.routes.js";
import feesRoutes from "./fees/routes/fees.routes.js";
import portalHomeworkRoutes from "./homework/routes/homework.routes.js";
import portalBehaviourRoutes from "./behaviour/routes/behaviour.routes.js";
import portalDiaryRoutes from "./diary/routes/diary.routes.js";
import portalCertificateRoutes from "./certificates/routes/certificate.routes.js";
import portalLeaveRoutes from "./leave-requests/routes/leaveRequest.routes.js";
import portalHelpdeskRoutes from "./helpdesk/routes/helpdesk.routes.js";
import portalPrivacyRoutes from "./privacy/routes/privacy.routes.js";
import homeRoutes from "./home/routes/home.routes.js";
import { inboxRoutes } from "../communication/index.js";

/* Portal module (self-service), mounted at /api/v1/me */
const router = createRouter();

router.use("/", learningRoutes);
router.use("/", homeRoutes);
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
