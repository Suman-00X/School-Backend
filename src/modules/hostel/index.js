import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import hostelRoutes from "./hostels/routes/hostel.routes.js";
import roomRoutes from "./rooms/routes/room.routes.js";
import allocationRoutes from "./allocations/routes/allocation.routes.js";
import availabilityRoutes from "./allocations/routes/availability.routes.js";
import rolloverRoutes from "./allocations/routes/rollover.routes.js";
import resourceRoutes from "./resources/routes/resource.routes.js";
import resourceAssignmentRoutes from "./resource-assignments/routes/resourceAssignment.routes.js";
import myHostelRoutes from "./my-hostel/routes/myHostel.routes.js";
import myWardenshipRoutes from "./my-wardenship/routes/myWardenship.routes.js";

/* Hostel module, mounted at /api/v1/hostel */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("hostel"));

router.use("/hostels", hostelRoutes);
router.use("/rooms", roomRoutes);
router.use("/allocations", allocationRoutes);
router.use("/allocation-rollovers", rolloverRoutes);
router.use("/bed-availability", availabilityRoutes);
router.use("/resources", resourceRoutes);
router.use("/resource-assignments", resourceAssignmentRoutes);
router.use("/my-hostel", myHostelRoutes);
router.use("/my-wardenship", myWardenshipRoutes);

export default router;
