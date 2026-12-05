import { ok } from "../../../../common/http/responses.js";
import { creditService } from "../services/credit.service.js";
import { amountText } from "../../../../common/utils/format.util.js";

export const creditController = {
  forStudent: async (req, res) =>
    ok(res, await creditService.forStudent(req.context, req.params.studentId), "Student credit retrieved successfully"),

  apply: async (req, res) => {
    const result = await creditService.applyToInvoice(req.context, req.params.invoiceId, req.body);
    return ok(
      res,
      result,
      `Credit of ${amountText(result.applied)} applied to ${result.invoice.invoiceNumber}. Remaining credit ${amountText(result.remainingCredit)}`
    );
  }
};
