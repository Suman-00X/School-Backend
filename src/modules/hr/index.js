import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import { myAttendanceRoutes, staffAttendanceRoutes } from "./staff-attendance/routes/staffAttendance.routes.js";
import { leaveBalanceRoutes, leaveRequestRoutes, myLeaveRoutes } from "./leaves/routes/leaveRequest.routes.js";
import leaveTypeRoutes from "./leaves/routes/leaveType.routes.js";
import employeeSalaryRoutes from "./payroll/routes/employeeSalary.routes.js";
import { myPayslipRoutes, payslipRoutes } from "./payroll/routes/payslip.routes.js";
import payrollRunRoutes from "./payroll/routes/payrollRun.routes.js";
import salaryComponentRoutes from "./payroll/routes/salaryComponent.routes.js";

/* HR module, mounted at /api/v1/hr */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("hr", { label: "HR" }));

router.use("/staff-attendance", staffAttendanceRoutes);
router.use("/leave-types", leaveTypeRoutes);
router.use("/leave-requests", leaveRequestRoutes);
router.use("/leave-balances", leaveBalanceRoutes);
router.use("/salary-components", salaryComponentRoutes);
router.use("/employee-salaries", employeeSalaryRoutes);
router.use("/payroll-runs", payrollRunRoutes);
router.use("/payslips", payslipRoutes);

/* Self-service for every employee: /hr/me/attendance, /leave-requests, /leave-balances, /payslips */
router.use("/me", myAttendanceRoutes);
router.use("/me", myLeaveRoutes);
router.use("/me", myPayslipRoutes);

export default router;
