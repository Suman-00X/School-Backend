import { asc, eq, gt, inArray } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { unprocessable } from "../../../../common/http/errors.js";
import { sum, toMinor } from "../../../../common/money/money.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { studentService } from "../../../users/students/index.js";
import { financePostings } from "../../ledger/index.js";
import { OPEN_INVOICE_STATUSES } from "../../shared/constants/finance.constants.js";
import { invoices } from "../models/invoice.schema.js";
import { invoiceRepository } from "../repositories/invoice.repository.js";
import { billingYear } from "./adHocInvoice.service.js";
import { issueStandalone, previousDuesHead } from "./standaloneInvoice.service.js";
import { fullName } from "../../../../common/utils/format.util.js";

const nameOf = student => fullName(student?.user);

/* Open invoices of a year with money still due, oldest first */
const openInvoices = (ctx, academicYearId, studentIds, { dbc } = {}) =>
  invoiceRepository.findMany(ctx.tenantId, {
    conditions: [
      eq(invoices.academicYearId, academicYearId),
      inArray(invoices.status, OPEN_INVOICE_STATUSES),
      gt(invoices.balance, "0"),
      studentIds && inArray(invoices.studentId, studentIds)
    ].filter(Boolean),
    orderBy: [asc(invoices.dueDate), asc(invoices.invoiceNumber)],
    dbc
  });

const years = async (ctx, { fromAcademicYearId, toAcademicYearId }) => {
  const from = await academicYearService.findById(ctx, fromAcademicYearId);
  if (!from) throw unprocessable("fromAcademicYearId does not refer to an academic year");
  const to = await billingYear(ctx, toAcademicYearId);
  if (to.startDate <= from.startDate) {
    throw unprocessable(`Dues are carried into a later year: ${to.yearName} does not come after ${from.yearName}`);
  }
  return { from, to };
};

export const carryForwardService = {
  /* Year end (AUD-032): each student's unpaid balances of one year move into a later one as a
     single ARREARS invoice there ("Previous dues"), one PREVIOUS_DUES line per old invoice,
     linked to it. The old invoices become CARRIED_FORWARD (paid no further there; their money
     so far stays on them). The old year may be archived; the new one may not. dryRun lists
     what would move. Students already carried have nothing open left, so running it again
     carries only what was billed since. Cancelling an arrears invoice with nothing paid on it
     reopens the old invoices. */
  carry: async (ctx, { fromAcademicYearId, toAcademicYearId, dueDate, issueDate, studentIds, dryRun = false }) => {
    const { from, to } = await years(ctx, { fromAcademicYearId, toAcademicYearId });
    const issuedOn = issueDate ?? (await tenantToday(ctx.tenantId));
    if (!dryRun && !dueDate) throw unprocessable("dueDate is required to carry dues forward");
    if (dueDate && dueDate < issuedOn) throw unprocessable("dueDate cannot be before the issue date");

    const open = await openInvoices(ctx, from.id, studentIds);
    const byStudent = Map.groupBy(open, invoice => invoice.studentId);
    const students = new Map(
      (await studentService.findManyByIds(ctx, [...byStudent.keys()])).map(student => [student.id, student])
    );
    const plan = [...byStudent].map(([studentId, list]) => ({
      studentId,
      studentName: nameOf(students.get(studentId)),
      admissionNumber: students.get(studentId)?.admissionNumber ?? null,
      invoices: list.map(i => ({ id: i.id, invoiceNumber: i.invoiceNumber, dueDate: i.dueDate, balance: i.balance })),
      amount: sum(list.map(i => i.balance))
    }));
    const summary = {
      fromAcademicYearId: from.id,
      toAcademicYearId: to.id,
      students: plan.length,
      invoices: open.length,
      total: sum(plan.map(p => p.amount))
    };
    if (dryRun) return { ...summary, dryRun: true, carried: plan };

    const carried = [];
    for (const entry of plan) {
      const result = await transaction(async tx => {
        /* Re-read under lock: a payment may have landed since the list was made */
        const locked = [];
        for (const { id } of entry.invoices) {
          const invoice = await invoiceRepository.lockForUpdate(ctx.tenantId, id, { dbc: tx });
          if (invoice && OPEN_INVOICE_STATUSES.includes(invoice.status) && toMinor(invoice.balance) > 0) {
            locked.push(invoice);
          }
        }
        if (!locked.length) return null;
        const head = await previousDuesHead(ctx, { dbc: tx });
        const arrears = await issueStandalone(
          ctx,
          {
            studentId: entry.studentId,
            academicYear: to,
            kind: "ARREARS",
            issueDate: issuedOn,
            dueDate,
            lines: locked.map(old => ({
              feeHeadId: head.id,
              description: `Previous dues: ${old.invoiceNumber} (${from.yearName}, due ${old.dueDate})`,
              amount: old.balance,
              lineType: "PREVIOUS_DUES",
              carriedFromInvoiceId: old.id
            })),
            note: `previous dues of ${from.yearName}`
          },
          { dbc: tx }
        );
        for (const old of locked) {
          await invoiceRepository.update(
            ctx.tenantId,
            old.id,
            { status: "CARRIED_FORWARD", carriedForwardToInvoiceId: arrears.id },
            { dbc: tx }
          );
        }
        await financePostings.duesCarried(
          ctx,
          { invoice: arrears, from: locked.map(old => ({ invoiceNumber: old.invoiceNumber, amount: old.balance })) },
          { dbc: tx }
        );
        return {
          ...entry,
          invoices: locked.map(i => ({
            id: i.id,
            invoiceNumber: i.invoiceNumber,
            dueDate: i.dueDate,
            balance: i.balance
          })),
          amount: arrears.total,
          arrearsInvoice: { id: arrears.id, invoiceNumber: arrears.invoiceNumber, dueDate: arrears.dueDate }
        };
      });
      if (result) carried.push(result);
    }
    return {
      ...summary,
      students: carried.length,
      invoices: carried.reduce((count, c) => count + c.invoices.length, 0),
      total: sum(carried.map(c => c.amount)),
      dryRun: false,
      carried
    };
  }
};
