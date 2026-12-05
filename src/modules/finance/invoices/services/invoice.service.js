import { and, eq, inArray, lt } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { fromMinor, sum, toMinor } from "../../../../common/money/money.js";
import { getTenant, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { concessionService } from "../../concessions/index.js";
import { creditService } from "../../credits/index.js";
import { installmentPlanService } from "../../installment-plans/index.js";
import { pastPaymentService } from "../../past-payments/index.js";
import { paymentService, refundService } from "../../payments/index.js";
import { EXECUTED_REFUND_STATUSES, OPEN_INVOICE_STATUSES } from "../../shared/constants/finance.constants.js";
import { statusFor } from "../../shared/utils/invoiceMath.util.js";
import { withUserName } from "../../shared/utils/userNames.util.js";
import { invoices } from "../models/invoice.schema.js";
import { invoiceRepository } from "../repositories/invoice.repository.js";
import { lowerOf, sortOrder } from "../../../../common/database/sorting.js";
import { studentNameSort } from "../../../users/shared/utils/sort.util.js";
import { postInvoice } from "./invoicePosting.service.js";

export const INVOICES_ISSUED = "finance.invoices.issued";

export const withDetails = {
  lines: {
    with: {
      feeHead: { columns: { id: true, name: true, code: true } },
      concessions: { columns: { concessionId: true, name: true, amount: true } }
    }
  },
  installment: { columns: { id: true, name: true, sequence: true, dueDate: true, sharePercent: true } },
  plan: { columns: { id: true, name: true } },
  structure: { columns: { id: true, name: true } },
  student: {
    columns: { id: true, studentCode: true, admissionNumber: true },
    with: { user: { columns: { firstName: true, lastName: true } } }
  }
};

/* Concessions of an invoice, totalled over its lines: [{ concessionId, name, amount }] */
export const concessionSummary = lines => {
  const totals = new Map();
  for (const { concessions = [] } of lines ?? []) {
    for (const { concessionId, name, amount } of concessions) {
      const entry = totals.get(concessionId) ?? { concessionId, name, minor: 0 };
      entry.minor += toMinor(amount);
      totals.set(concessionId, entry);
    }
  }
  return [...totals.values()].map(({ minor, ...entry }) => ({ ...entry, amount: fromMinor(minor) }));
};

/* The API shape of an invoice: overdue flag, concessions applied, late-fee waiver */
const view = (invoice, today) =>
  invoice && {
    ...invoice,
    isOverdue: OPEN_INVOICE_STATUSES.includes(invoice.status) && invoice.dueDate < today,
    concessions: concessionSummary(invoice.lines),
    lateFeeWaiver: invoice.lateFeeWaivedAt
      ? {
          amount: invoice.lateFeeWaivedAmount,
          reason: invoice.lateFeeWaiverReason,
          waivedAt: invoice.lateFeeWaivedAt,
          waivedBy: invoice.lateFeeWaivedBy
        }
      : null
  };

const settledStatus = (invoice, amountPaid) =>
  invoice.status === "CARRIED_FORWARD" ? invoice.status : statusFor(invoice.total, amountPaid);

/* ?sort= fields (the validator lists the same) */
const INVOICE_SORTS = {
  invoiceNumber: lowerOf(invoices.invoiceNumber),
  student: studentNameSort(invoices.studentId),
  issueDate: invoices.issueDate,
  dueDate: invoices.dueDate,
  total: invoices.total,
  amountPaid: invoices.amountPaid,
  balance: invoices.balance,
  status: invoices.status,
  createdAt: invoices.createdAt
};

export const invoiceService = {
  /* Year-scoped list */
  list: async (ctx, { page, limit, sort, status, kind, studentId, feeStructureId, installmentPlanId, overdue }) => {
    const today = await tenantToday(ctx.tenantId);
    const result = await invoiceRepository.list(ctx.tenantId, {
      page,
      limit,
      orderBy: sortOrder(sort, INVOICE_SORTS),
      with: withDetails,
      conditions: [
        eq(invoices.academicYearId, ctx.academicYearId),
        status && eq(invoices.status, status),
        kind && eq(invoices.kind, kind),
        studentId && eq(invoices.studentId, studentId),
        feeStructureId && eq(invoices.feeStructureId, feeStructureId),
        installmentPlanId && eq(invoices.installmentPlanId, installmentPlanId),
        overdue && and(inArray(invoices.status, OPEN_INVOICE_STATUSES), lt(invoices.dueDate, today))
      ].filter(Boolean)
    });
    return { ...result, rows: result.rows.map(row => view(row, today)) };
  },

  getById: async (ctx, invoiceId) => {
    const invoice = await invoiceRepository.findById(ctx.tenantId, invoiceId, { with: withDetails });
    if (!invoice) throw notFound("Invoice");
    const [payments, creditApplications] = await Promise.all([
      paymentService.forInvoice(ctx, invoiceId),
      creditService.appliedTo(ctx, invoiceId)
    ]);
    const detail = view(invoice, await tenantToday(ctx.tenantId));
    const lateFeeWaiver = detail.lateFeeWaiver && (await withUserName(ctx, detail.lateFeeWaiver, ["waivedBy"]));
    return { ...detail, lateFeeWaiver, payments, creditApplications };
  },

  /* Only invoices with nothing paid can be cancelled (locked: a payment may be arriving) */
  cancel: async (ctx, invoiceId, { reason }) =>
    transaction(async tx => {
      const invoice = await invoiceRepository.lockForUpdate(ctx.tenantId, invoiceId, { dbc: tx });
      if (!invoice) throw notFound("Invoice");
      if (invoice.status === "CANCELLED") throw conflict("The invoice is already cancelled");
      if (invoice.status === "CARRIED_FORWARD") {
        throw conflict("Its dues were carried forward to a later year; cancel that arrears invoice to reopen it first");
      }
      if (toMinor(invoice.amountPaid) > 0) throw unprocessable("An invoice with payments cannot be cancelled");
      const cancelled = await invoiceRepository.update(
        ctx.tenantId,
        invoiceId,
        { status: "CANCELLED", cancelledAt: new Date(), cancelReason: reason },
        { dbc: tx }
      );
      await postInvoice(ctx, invoiceId, "cancelled", { dbc: tx, note: reason });
      /* An arrears invoice gives the dues back: the invoices it carried are open again */
      if (invoice.kind === "ARREARS") {
        const carried = await invoiceRepository.findMany(ctx.tenantId, {
          conditions: [eq(invoices.carriedForwardToInvoiceId, invoiceId), eq(invoices.status, "CARRIED_FORWARD")],
          dbc: tx
        });
        for (const { id } of carried) {
          const old = await invoiceRepository.lockForUpdate(ctx.tenantId, id, { dbc: tx });
          await invoiceRepository.update(
            ctx.tenantId,
            id,
            { status: statusFor(old.total, old.amountPaid), carriedForwardToInvoiceId: null },
            { dbc: tx }
          );
        }
        return { ...cancelled, reopenedInvoices: carried.map(i => i.invoiceNumber) };
      }
      return cancelled;
    }),

  /* Everything a student owes and paid in a year: plan, concessions, invoices with
     gross / concession / net, payments, and unused credit */
  statement: async (ctx, studentId, { academicYearId } = {}) => {
    const year = academicYearId
      ? await academicYearService.findById(ctx, academicYearId)
      : await academicYearService.findCurrent(ctx);
    if (!year) throw unprocessable("No academic year found for this statement");
    const today = await tenantToday(ctx.tenantId);
    const school = await getTenant(ctx.tenantId);

    const rows = await invoiceRepository.findMany(ctx.tenantId, {
      conditions: [eq(invoices.studentId, studentId), eq(invoices.academicYearId, year.id)],
      with: withDetails
    });
    const live = rows.filter(invoice => invoice.status !== "CANCELLED");
    const [payments, grants, assigned, credit, refunds, pastPayments] = await Promise.all([
      /* Including money that reached a cancelled invoice (kept as credit) */
      paymentService.forStudent(
        ctx,
        studentId,
        rows.map(invoice => invoice.id)
      ),
      concessionService.grantsInYear(ctx, year.id, [studentId]),
      installmentPlanService.assignedInYear(ctx, year.id, [studentId]),
      creditService.forStudent(ctx, studentId),
      refundService.forStatement(ctx, studentId, {
        invoiceIds: rows.map(invoice => invoice.id),
        from: year.startDate,
        to: year.endDate
      }),
      pastPaymentService.forStudent(ctx, studentId)
    ]);
    /* Refunds whose money has left (requests, rejections and failures moved nothing) */
    const liveRefunds = refunds.filter(refund => EXECUTED_REFUND_STATUSES.includes(refund.status));
    const [plan] = await installmentPlanService.findManyByIds(ctx, [assigned.get(studentId)].filter(Boolean));
    const applied = concessionSummary(live.flatMap(invoice => invoice.lines));

    return {
      studentId,
      academicYearId: year.id,
      /* The school's currency (families cannot read the school settings) */
      currency: school?.currency ?? "INR",
      /* null: each fee structure's default plan */
      installmentPlan: plan ? { id: plan.id, name: plan.name, installmentCount: plan.installments.length } : null,
      concessions: grants.map(grant => ({
        grantId: grant.id,
        concessionId: grant.concessionId,
        name: grant.concession.name,
        category: grant.concession.category,
        concessionType: grant.concession.concessionType,
        value: grant.concession.value,
        reason: grant.reason,
        /* Taken off this year's live invoices so far */
        amount: applied.find(a => a.concessionId === grant.concessionId)?.amount ?? 0
      })),
      totals: {
        gross: sum(live.map(i => i.subtotal)),
        concessions: sum(live.map(i => i.discount)),
        lateFees: sum(live.map(i => i.lateFee)),
        lateFeesWaived: sum(live.map(i => i.lateFeeWaivedAmount)),
        billed: sum(live.map(i => i.total)),
        /* Net of refunds: refunded money is no longer on the invoices */
        paid: sum(live.map(i => i.amountPaid)),
        refunded: sum(liveRefunds.map(r => r.amount)),
        /* Dues carried into a later year are owed there, not here */
        balance: sum(live.filter(i => i.status !== "CARRIED_FORWARD").map(i => i.balance)),
        carriedForward: sum(live.filter(i => i.status === "CARRIED_FORWARD").map(i => i.balance)),
        overdue: sum(
          live.filter(i => OPEN_INVOICE_STATUSES.includes(i.status) && i.dueDate < today).map(i => i.balance)
        )
      },
      credit: { balance: credit.balance },
      invoices: rows.map(invoice => view(invoice, today)),
      payments,
      refunds,
      creditEntries: credit.entries,
      /* Paid before the school moved in (AUD-031): for reference, not part of the totals */
      pastPayments: pastPayments.map(({ id, paidOn, amount, receiptNumber, method, description }) => ({
        id,
        paidOn,
        amount,
        receiptNumber,
        method,
        description
      }))
    };
  },

  /* For other submodules */
  existsForStructure: (ctx, feeStructureId) =>
    invoiceRepository.exists(ctx.tenantId, [eq(invoices.feeStructureId, feeStructureId)]),

  existsForPlan: (ctx, installmentPlanId) =>
    invoiceRepository.exists(ctx.tenantId, [eq(invoices.installmentPlanId, installmentPlanId)]),

  /* Which of these structures or plans have invoices (cancelled ones too): Set of ids */
  structuresWithInvoices: (ctx, feeStructureIds) =>
    invoiceRepository.idsWithInvoices(ctx.tenantId, invoices.feeStructureId, feeStructureIds),

  plansWithInvoices: (ctx, installmentPlanIds) =>
    invoiceRepository.idsWithInvoices(ctx.tenantId, invoices.installmentPlanId, installmentPlanIds),

  existsForStructurePlan: (ctx, feeStructureId, installmentPlanId) =>
    invoiceRepository.exists(ctx.tenantId, [
      eq(invoices.feeStructureId, feeStructureId),
      eq(invoices.installmentPlanId, installmentPlanId),
      inArray(invoices.status, ["ISSUED", "PARTIALLY_PAID", "PAID"])
    ]),

  findById: (ctx, invoiceId) => invoiceRepository.findById(ctx.tenantId, invoiceId),

  /* With lines and concessions (receipts) */
  findDetailed: (ctx, invoiceId) => invoiceRepository.findById(ctx.tenantId, invoiceId, { with: withDetails }),

  findManyByIds: (ctx, invoiceIds) =>
    invoiceIds.length
      ? invoiceRepository.findMany(ctx.tenantId, { conditions: [inArray(invoices.id, invoiceIds)] })
      : [],

  /* Fees past their due date and still unpaid on `asOf` (any year), per student:
     Map(studentId -> amount); students who owe nothing are left out (exam eligibility) */
  overdueByStudent: async (ctx, studentIds, { asOf }) =>
    studentIds.length
      ? new Map(
          (await invoiceRepository.overdueByStudent(ctx.tenantId, studentIds, asOf)).map(row => [
            row.studentId,
            fromMinor(toMinor(row.overdue))
          ])
        )
      : new Map(),

  /* All tenants: open invoices due within `days` days or overdue (reminders) */
  findOpenDueWithin: days => invoiceRepository.findOpenDueWithin(days),

  lockForUpdate: (tenantId, invoiceId, options) => invoiceRepository.lockForUpdate(tenantId, invoiceId, options),

  /* Take refunded money off a locked invoice. The caller makes sure it was paid. An invoice
     carried forward stays so (its balance lives on the arrears invoice). */
  removePayment: (tenantId, invoice, amount, { dbc }) => {
    const amountPaid = fromMinor(toMinor(invoice.amountPaid) - toMinor(amount));
    return invoiceRepository.update(
      tenantId,
      invoice.id,
      { amountPaid, status: settledStatus(invoice, amountPaid) },
      { dbc }
    );
  },

  /* Add money to a locked invoice. The caller makes sure it does not exceed the balance. */
  applyPayment: (tenantId, invoice, amount, { dbc }) => {
    const amountPaid = fromMinor(toMinor(invoice.amountPaid) + toMinor(amount));
    return invoiceRepository.update(
      tenantId,
      invoice.id,
      { amountPaid, status: settledStatus(invoice, amountPaid) },
      { dbc }
    );
  }
};
