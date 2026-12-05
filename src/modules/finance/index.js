import { createRouter } from "../../common/http/router.js";
import { activityRoutes } from "../../common/audit/activity.routes.js";
import feeHeadRoutes from "./fee-heads/routes/feeHead.routes.js";
import { installmentPlanRoutes, planAssignmentRoutes } from "./installment-plans/routes/installmentPlan.routes.js";
import lateFeeRuleRoutes from "./late-fee-rules/routes/lateFeeRule.routes.js";
import feeStructureRoutes from "./fee-structures/routes/feeStructure.routes.js";
import { concessionGrantRoutes, concessionRoutes } from "./concessions/routes/concession.routes.js";
import { invoiceRoutes, statementRoutes } from "./invoices/routes/invoice.routes.js";
import {
  invoicePaymentRoutes,
  paymentRoutes,
  paymentWebhookRoutes,
  refundRoutes,
  studentRefundRoutes
} from "./payments/routes/payment.routes.js";
import { invoiceCreditRoutes, studentCreditRoutes } from "./credits/routes/credit.routes.js";
import paymentSettingsRoutes from "./payment-settings/routes/paymentSettings.routes.js";
import ledgerRoutes from "./ledger/routes/ledger.routes.js";
import financeSettingsRoutes from "./settings/routes/financeSettings.routes.js";
import settlementRoutes from "./settlements/routes/settlement.routes.js";

/* Finance module, mounted at /api/v1/finance */
const router = createRouter();

/* The module's activity log (first: no other path may capture it) */
router.use("/activity", activityRoutes("finance"));

router.use("/fee-heads", feeHeadRoutes);
router.use("/installment-plans", installmentPlanRoutes);
router.use("/plan-assignments", planAssignmentRoutes);
router.use("/late-fee-rules", lateFeeRuleRoutes);
router.use("/fee-structures", feeStructureRoutes);
router.use("/concessions", concessionRoutes);
router.use("/concession-grants", concessionGrantRoutes);
router.use("/invoices", invoicePaymentRoutes);
router.use("/invoices", invoiceCreditRoutes);
router.use("/invoices", invoiceRoutes);
router.use("/payments", paymentRoutes);
router.use("/refunds", refundRoutes);
router.use("/students", statementRoutes);
router.use("/students", studentCreditRoutes);
router.use("/students", studentRefundRoutes);
router.use("/payment-settings", paymentSettingsRoutes);
router.use("/ledger", ledgerRoutes);
router.use("/settings", financeSettingsRoutes);
router.use("/settlements", settlementRoutes);

export default router;

/* The payment gateway's webhook, mounted by src/routes.js before authentication */
export { paymentWebhookRoutes };
