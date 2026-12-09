import { accepted, created, ok, paginated } from "../../../../common/http/responses.js";
import { adHocInvoiceService } from "../services/adHocInvoice.service.js";
import { carryForwardService } from "../services/carryForward.service.js";
import { invoiceService } from "../services/invoice.service.js";
import { invoiceIssuingService } from "../services/invoiceIssuing.service.js";
import { lateFeeService } from "../services/lateFee.service.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";

/* Amounts in messages as the school writes them, "₹1,500.00" (D-90) */
const moneyOf = async req => (await schoolFormat(req.context.tenantId)).money;

export const invoiceController = {
  /* 201 with the invoices when issued in the request; 202 with the run when queued (large
     generations, or background: true): poll GET /generation-runs/:runId (AUD-021) */
  generate: async (req, res) => {
    const result = await invoiceIssuingService.generate(req.context, req.body);
    if (result.queued) {
      res.location(`${req.baseUrl}/generation-runs/${result.run.id}`);
      return accepted(
        res,
        result.run,
        `Invoice generation queued for ${result.run.studentsTotal} student(s); follow its progress in the run`
      );
    }
    const { queued: _queued, ...issued } = result;
    return created(
      res,
      issued,
      `${issued.created} invoice(s) issued through ${issued.throughDate}, ${issued.skipped} already invoiced`
    );
  },

  listRuns: async (req, res) =>
    paginated(
      res,
      await invoiceIssuingService.listRuns(req.context, req.query),
      "Invoice generation runs retrieved successfully"
    ),

  getRun: async (req, res) => {
    const run = await invoiceIssuingService.getRun(req.context, req.params.runId);
    const message =
      run.status === "COMPLETED"
        ? `Invoice generation finished: ${run.created} invoice(s) issued, ${run.skipped} already invoiced`
        : run.status === "FAILED"
          ? `Invoice generation stopped: ${run.error}`
          : `Invoice generation ${run.status.toLowerCase()}: ${run.studentsDone} of ${run.studentsTotal} student(s) done`;
    return ok(res, run, message);
  },

  /* Ad hoc charges: one invoice per student */
  charge: async (req, res) => {
    const result = await adHocInvoiceService.charge(req.context, req.body);
    return created(res, result, `${result.created} invoice(s) issued`);
  },

  /* Year end: unpaid balances into a later year */
  carryForward: async (req, res) => {
    const money = await moneyOf(req);
    const result = await carryForwardService.carry(req.context, req.body);
    const what = `${result.invoices} invoice(s) of ${result.students} student(s), ${money(result.total)} in all`;
    return result.dryRun
      ? ok(res, result, `Dry run: ${what} would be carried forward`)
      : created(res, result, `Carried forward ${what}`);
  },

  list: async (req, res) =>
    paginated(res, await invoiceService.list(req.context, req.query), "Invoices retrieved successfully"),

  getById: async (req, res) =>
    ok(res, await invoiceService.getById(req.context, req.params.invoiceId), "Invoice retrieved successfully"),

  cancel: async (req, res) => {
    const invoice = await invoiceService.cancel(req.context, req.params.invoiceId, req.body);
    const reopened = invoice.reopenedInvoices?.length ? `; ${invoice.reopenedInvoices.join(", ")} open again` : "";
    return ok(res, invoice, `Invoice cancelled successfully${reopened}`);
  },

  waiveLateFee: async (req, res) => {
    const money = await moneyOf(req);
    const { invoice, waivedAmount } = await lateFeeService.waive(req.context, req.params.invoiceId, req.body);
    return ok(
      res,
      invoice,
      `Late fee of ${money(waivedAmount)} waived on ${invoice.invoiceNumber}; no late fee will be charged on it`
    );
  },

  reinstateLateFee: async (req, res) => {
    const money = await moneyOf(req);
    const invoice = await lateFeeService.reinstate(req.context, req.params.invoiceId);
    return ok(res, invoice, `Late fee reinstated on ${invoice.invoiceNumber} (now ${money(invoice.lateFee)})`);
  },

  statement: async (req, res) =>
    ok(
      res,
      await invoiceService.statement(req.context, req.params.studentId, req.query),
      "Fee statement retrieved successfully"
    )
};
