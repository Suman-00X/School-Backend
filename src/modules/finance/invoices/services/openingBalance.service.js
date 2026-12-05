import { eq, inArray, ne } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { invoices } from "../models/invoice.schema.js";
import { invoiceRepository } from "../repositories/invoice.repository.js";
import { issueStandalone, previousDuesHead } from "./standaloneInvoice.service.js";

/* What students owed when the school moved in (AUD-031): one OPENING_BALANCE invoice per
   student and year, posted Dr receivables / Cr opening balance equity (3000) on the date of
   the balance, so no fee income is counted twice. Shown to families as previous dues. */
export const openingBalanceService = {
  /* For imports: the students' live opening balances of a year -> Map(studentId -> invoice) */
  existing: async (ctx, academicYearId, studentIds) =>
    new Map(
      (studentIds.length
        ? await invoiceRepository.findMany(ctx.tenantId, {
            conditions: [
              eq(invoices.academicYearId, academicYearId),
              eq(invoices.kind, "OPENING_BALANCE"),
              inArray(invoices.studentId, [...new Set(studentIds)]),
              ne(invoices.status, "CANCELLED")
            ]
          })
        : []
      ).map(invoice => [invoice.studentId, invoice])
    ),

  /* Bring one student's balance in (its own transaction) */
  bring: (ctx, { studentId, academicYear, amount, asOfDate, dueDate, description }) =>
    transaction(async tx => {
      const head = await previousDuesHead(ctx, { dbc: tx });
      return issueStandalone(
        ctx,
        {
          studentId,
          academicYear,
          kind: "OPENING_BALANCE",
          issueDate: asOfDate,
          dueDate,
          lines: [{ feeHeadId: head.id, description, amount, lineType: "OPENING_BALANCE" }],
          note: "opening balance"
        },
        { dbc: tx }
      );
    })
};
