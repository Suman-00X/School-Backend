import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import libraryPolicyRoutes from "./policy/routes/libraryPolicy.routes.js";
import circulationRuleRoutes from "./circulation-rules/routes/circulationRule.routes.js";
import bookRoutes, { catalogueRoutes } from "./books/routes/book.routes.js";
import { bookCopyRoutes, copyRoutes } from "./copies/routes/copy.routes.js";
import { borrowerRoutes, loanRoutes, myFineRoutes, myLoanRoutes } from "./loans/routes/loan.routes.js";
import { holdRoutes, myHoldRoutes } from "./holds/routes/hold.routes.js";
import stockCheckRoutes from "./stock-checks/routes/stockCheck.routes.js";
import libraryReportRoutes from "./reports/routes/report.routes.js";
import libraryClosureRoutes from "./closures/routes/libraryClosure.routes.js";

/* Library module, mounted at /api/v1/library */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("library"));

router.use("/policy", libraryPolicyRoutes);
router.use("/circulation-rules", circulationRuleRoutes);
router.use("/closures", libraryClosureRoutes);
router.use("/catalogue", catalogueRoutes);
router.use("/books", bookCopyRoutes);
router.use("/books", bookRoutes);
router.use("/copies", copyRoutes);
router.use("/loans", loanRoutes);
router.use("/holds", holdRoutes);
router.use("/borrowers", borrowerRoutes);
router.use("/stock-checks", stockCheckRoutes);
router.use("/reports", libraryReportRoutes);
/* Self-service */
router.use("/my-loans", myLoanRoutes);
router.use("/my-holds", myHoldRoutes);
router.use("/my-fines", myFineRoutes);

export default router;
