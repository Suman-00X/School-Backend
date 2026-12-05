import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import vehicleRoutes from "./vehicles/routes/vehicle.routes.js";
import rosterRoutes from "./roster/routes/roster.routes.js";
import routeRoutes from "./routes/routes/route.routes.js";
import feeSlabRoutes from "./fee-slabs/routes/feeSlab.routes.js";
import assignmentRoutes from "./assignments/routes/assignment.routes.js";
import myTransportRoutes from "./my-transport/routes/myTransport.routes.js";

/* Transport module, mounted at /api/v1/transport */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("transport"));

router.use("/vehicles", vehicleRoutes);
router.use("/routes", rosterRoutes);
router.use("/routes", routeRoutes);
router.use("/fee-slabs", feeSlabRoutes);
router.use("/assignments", assignmentRoutes);
router.use("/my-transport", myTransportRoutes);

export default router;
