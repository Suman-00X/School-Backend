import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import accountRoutes from "./accounts/routes/account.routes.js";
import staffRoutes from "./staff/routes/staff.routes.js";
import teacherRoutes from "./teachers/routes/teacher.routes.js";
import parentRoutes from "./parents/routes/parent.routes.js";
import studentRoutes from "./students/routes/student.routes.js";

/* Users module, mounted at /api/v1/users */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("users"));

router.use("/staff", staffRoutes);
router.use("/teachers", teacherRoutes);
router.use("/parents", parentRoutes);
router.use("/students", studentRoutes);

/* Last: /:userId would otherwise capture the paths above */
router.use("/", accountRoutes);

export default router;
