import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { payrollRunController as controller } from "../controllers/payroll.controller.js";
import { PAYROLL_RUN_PERMISSIONS as can } from "../permissions/payroll.permissions.js";
import { payrollRunValidators as rules } from "../validators/payroll.validator.js";
import { payrollResponses as out } from "../validators/payroll.responses.js";

/* /api/v1/hr/payroll-runs */
const router = createRouter();

/* One run per month; created as a DRAFT with every payslip computed */
router.post("/", authorize(can.run), validate(rules.create), responds(out.runComputed), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.runs, { page: true }), controller.list);
router.get("/:runId", authorize(can.read), validate(rules.getById), responds(out.run), controller.getById);
router.get(
  "/:runId/payslips",
  authorize(can.read),
  validate(rules.payslips),
  responds(out.payslips, { page: true }),
  controller.payslips
);
router.post(
  "/:runId/recalculation",
  authorize(can.run),
  validate(rules.getById),
  responds(out.runComputed, { status: 200 }),
  controller.recalculate
);
router.post(
  "/:runId/finalization",
  authorize(can.finalize),
  validate(rules.getById),
  responds(out.run, { status: 200 }),
  controller.finalize
);
/* A draft made by mistake; a finalized run cannot be deleted */
router.delete("/:runId", authorize(can.run), validate(rules.getById), responds(out.removed), controller.remove);

export default router;
