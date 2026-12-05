import { z } from "../../../../common/validation/zod.js";
import { named } from "../../../../common/openapi/responses.js";
import { FamilyFeeStatement, FamilyInvoiceDetail } from "../../../finance/invoices/index.js";
import { FamilyPaymentConfirmation, PaymentOrder } from "../../../finance/payments/index.js";

/* What /api/v1/me/students/:studentId/fees and the family's invoice and payment routes answer
   (AUD-174): the family views of the finance shapes (no staff identities, notes, reasons or
   gateway ids: AR-CQF-1), plus whether the school takes payments online. Receipts are PDFs
   (no schema). */

/* onlinePayments false: the family pays at the school's fee counter */
const online = z.boolean().describe("The school takes payments online (else at the fee counter)");

/* The statement a family sees: refund requests and rejections are left out */
export const PortalFeeStatement = named("PortalFeeStatement", FamilyFeeStatement.extend({ onlinePayments: online }));

export const PortalInvoiceDetail = named(
  "PortalInvoiceDetail",
  FamilyInvoiceDetail.extend({ currency: z.string(), onlinePayments: online })
);

export const feesResponses = {
  statement: PortalFeeStatement,
  invoice: PortalInvoiceDetail,
  order: PaymentOrder,
  payment: FamilyPaymentConfirmation
};
