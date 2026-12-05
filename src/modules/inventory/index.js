import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import categoryRoutes from "./categories/routes/category.routes.js";
import vendorRoutes from "./vendors/routes/vendor.routes.js";
import itemRoutes from "./items/routes/item.routes.js";
import { itemMovementRoutes, movementRoutes } from "./stock/routes/stock.routes.js";
import inventoryReportRoutes from "./reports/routes/report.routes.js";

/* Inventory module, mounted at /api/v1/inventory.
   Publishes "inventory.item.lowStock" (see shared/constants/inventory.constants.js). */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("inventory"));

router.use("/categories", categoryRoutes);
router.use("/vendors", vendorRoutes);
router.use("/items", itemMovementRoutes);
router.use("/items", itemRoutes);
router.use("/movements", movementRoutes);
router.use("/reports", inventoryReportRoutes);

export default router;
