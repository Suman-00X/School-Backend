import { ok } from "../../../../common/http/responses.js";
import { creditService } from "../services/credit.service.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";

/* Amounts in messages as the school writes them, "₹1,500.00" (D-90) */
const moneyOf = async req => (await schoolFormat(req.context.tenantId)).money;

export const creditController = {
  forStudent: async (req, res) =>
    ok(res, await creditService.forStudent(req.context, req.params.studentId), "Student credit retrieved successfully"),

  apply: async (req, res) => {
    const money = await moneyOf(req);
    const result = await creditService.applyToInvoice(req.context, req.params.invoiceId, req.body);
    return ok(
      res,
      result,
      `Credit of ${money(result.applied)} applied to ${result.invoice.invoiceNumber}. Remaining credit ${money(result.remainingCredit)}`
    );
  }
};
