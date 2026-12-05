import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { studentService } from "../../../users/students/index.js";
import { feeHeadService } from "../../fee-heads/index.js";
import { INVOICES_ISSUED } from "./invoice.service.js";
import { issueStandalone } from "./standaloneInvoice.service.js";

/* The year an invoice is billed in: the one named, else the current one. An archived year is
   not billed again (AR-E1-2): its existing invoices can still be paid. */
export const billingYear = async (ctx, academicYearId) => {
  const year = academicYearId
    ? await academicYearService.findById(ctx, academicYearId)
    : await academicYearService.findCurrent(ctx);
  if (!year) throw unprocessable("No academic year to bill in. Set a current year or send academicYearId.");
  if (year.archivedAt) {
    throw conflict(
      `Academic year ${year.yearName} is archived, so no new invoices are issued for it. Its existing invoices can still be paid.`
    );
  }
  return year;
};

export const adHocInvoiceService = {
  /* Charges for one student or a chosen set (AUD-032): an admission fee, a uniform, an exam
     re-sit, a fine. Each student gets one AD_HOC invoice with these lines (fee head, amount,
     optional description), due on dueDate, posted to fee income like any invoice. Billed in
     the named or current year, never an archived one. */
  charge: async (ctx, { studentIds, academicYearId, issueDate, dueDate, lines, notes }) => {
    const year = await billingYear(ctx, academicYearId);
    const issuedOn = issueDate ?? (await tenantToday(ctx.tenantId));
    if (dueDate < issuedOn) throw unprocessable("dueDate cannot be before the issue date");

    const students = await studentService.findManyByIds(ctx, studentIds);
    if (students.length !== new Set(studentIds).size) throw unprocessable("Some of the students do not exist");
    const heads = new Map();
    for (const feeHeadId of new Set(lines.map(line => line.feeHeadId))) {
      const head = await feeHeadService.findById(ctx, feeHeadId);
      if (!head) throw unprocessable("Some of the fee heads do not exist");
      heads.set(feeHeadId, head);
    }
    const invoiceLines = lines.map(line => ({
      feeHeadId: line.feeHeadId,
      description: line.description ?? heads.get(line.feeHeadId).name,
      amount: line.amount
    }));

    const created = await transaction(async tx => {
      const issued = [];
      for (const studentId of studentIds) {
        const invoice = await issueStandalone(
          ctx,
          {
            studentId,
            academicYear: year,
            kind: "AD_HOC",
            issueDate: issuedOn,
            dueDate,
            lines: invoiceLines,
            notes,
            note: invoiceLines.map(l => l.description).join(", ")
          },
          { dbc: tx }
        );
        issued.push({
          id: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          studentId,
          dueDate: invoice.dueDate,
          total: invoice.total
        });
      }
      return issued;
    });

    await publish(INVOICES_ISSUED, { tenantId: ctx.tenantId, invoiceIds: created.map(i => i.id) });
    return { created: created.length, academicYearId: year.id, invoices: created };
  }
};
