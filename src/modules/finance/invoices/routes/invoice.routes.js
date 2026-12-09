import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { idempotent } from "../../../../common/http/idempotency.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { invoiceController as controller } from "../controllers/invoice.controller.js";
import { INVOICE_PERMISSIONS as can } from "../permissions/invoice.permissions.js";
import { invoiceValidators as rules } from "../validators/invoice.validator.js";
import { invoiceResponses as out } from "../validators/invoice.responses.js";

/* /api/v1/finance/invoices */
export const invoiceRoutes = createRouter();

/* Issuing creates invoices in bulk, scheduled by each student's installment plan */
invoiceRoutes.post(
  "/generation",
  authorize(can.issue),
  validate(rules.generate),
  responds(out.generation, {
    status: [201, 202, 200],
    description: "Issued in the request (201), queued as a run (202, the run), or a dry run (200, the preview)"
  }),
  controller.generate
);
/* Bulk generations and their progress (a large one runs in the background, AUD-021) */
invoiceRoutes.get(
  "/generation-runs",
  authorize(can.read),
  validate(rules.listRuns),
  responds(out.runs, { page: true }),
  controller.listRuns
);
invoiceRoutes.get(
  "/generation-runs/:runId",
  authorize(can.read),
  validate(rules.getRun),
  responds(out.run),
  controller.getRun
);
/* Ad hoc charges for one student or a chosen set (admission fee, uniform, fine) */
invoiceRoutes.post(
  "/",
  authorize(can.issue),
  validate(rules.charge),
  idempotent("finance.invoices.charge"),
  responds(out.charge),
  controller.charge
);
/* Year end: each student's unpaid balances of one year into a later one as previous dues */
invoiceRoutes.post(
  "/carry-forward",
  authorize(can.issue),
  validate(rules.carryForward),
  idempotent("finance.invoices.carryForward"),
  responds(out.carryForward, { status: [201, 200], description: "Carried forward (201), or a dry run (200)" }),
  controller.carryForward
);
invoiceRoutes.get(
  "/",
  authorize(can.read),
  validate(rules.list),
  inYear,
  responds(out.many, { page: true }),
  controller.list
);
invoiceRoutes.get(
  "/:invoiceId",
  authorize(can.read),
  validate(rules.getById),
  responds(out.detail),
  controller.getById
);
invoiceRoutes.post(
  "/:invoiceId/cancellation",
  authorize(can.cancel),
  validate(rules.cancel),
  responds(out.cancelled, { status: 200 }),
  controller.cancel
);
invoiceRoutes.post(
  "/:invoiceId/late-fee-waiver",
  authorize(can.waiveLateFee),
  validate(rules.waiveLateFee),
  responds(out.detail, { status: 200 }),
  controller.waiveLateFee
);
invoiceRoutes.delete(
  "/:invoiceId/late-fee-waiver",
  authorize(can.waiveLateFee),
  validate(rules.reinstateLateFee),
  responds(out.detail),
  controller.reinstateLateFee
);

/* /api/v1/finance/students/:studentId/statement */
export const statementRoutes = createRouter();
statementRoutes.get(
  "/:studentId/statement",
  authorize(can.read),
  validate(rules.statement),
  responds(out.statement),
  controller.statement
);
