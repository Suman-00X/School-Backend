import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { invoiceRepository } from "../../invoices/repositories/invoice.repository.js";

/* Fees past their due date and still unpaid on `asOf` (any year), per student:
   Map(studentId -> amount); students who owe nothing are left out (exam eligibility).
   A read only (the invoices table): other modules use it without loading the finance services,
   which depend on academics (AR-CQB-3). */
export const overdueByStudent = async (ctx, studentIds, { asOf }) =>
  studentIds.length
    ? new Map(
        (await invoiceRepository.overdueByStudent(ctx.tenantId, studentIds, asOf)).map(row => [
          row.studentId,
          fromMinor(toMinor(row.overdue))
        ])
      )
    : new Map();
