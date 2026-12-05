/* Rebuilding a student's unpaid invoices: re-issuing them for a new installment plan, recalculating their lines */
import { conflict } from "../../../../common/http/errors.js";
import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { maxDate } from "../../../../common/utils/date.util.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { concessionService } from "../../concessions/index.js";
import { feeStructureService } from "../../fee-structures/index.js";
import { statusFor } from "../../shared/utils/invoiceMath.util.js";
import { invoiceRepository } from "../repositories/invoice.repository.js";
import { amountsOf, buildLines, concessionsOf, issueOne, planFor } from "./invoiceBatch.service.js";
import { postInvoice } from "./invoicePosting.service.js";
import { usageBasis } from "./usageCharges.service.js";
import { fullName } from "../../../../common/utils/format.util.js";

const nameOf = student => fullName(student?.user);

/* Lines compared by what they charge and which concessions took what */
const signature = lines =>
  lines
    .map(
      l =>
        `${l.feeHeadId}:${toMinor(l.amount)}:${toMinor(l.discount)}:${(l.concessions ?? [])
          .map(c => `${c.concessionId}=${toMinor(c.amount)}`)
          .sort()
          .join(",")}`
    )
    .sort()
    .join("|");

/* A student's plan for the year is changing (their plan row is locked by the caller).
   Refused once any invoice of the year has money on it. Otherwise each structure's
   unpaid invoices under the old plan are cancelled and the new plan's installments
   due by the latest cancelled due date (at least its first) are issued instead. */
export const rescheduleForPlanChange = async (ctx, { student, academicYear, installmentPlanId }, { dbc }) => {
  const live = await invoiceRepository.lockLiveForStudent(ctx.tenantId, student.id, academicYear.id, { dbc });
  /* Dues carried into a later year count as settled here: the plan no longer changes */
  const paid = live.filter(invoice => toMinor(invoice.amountPaid) > 0 || invoice.status === "CARRIED_FORWARD");
  if (paid.length) {
    throw conflict(
      `${nameOf(student)} has already paid towards ${academicYear.yearName} invoices (${paid
        .map(i => i.invoiceNumber)
        .join(", ")}); the installment plan can no longer change`
    );
  }
  const result = { cancelled: [], issued: [] };
  if (!live.length) return result;

  const concessions = concessionsOf(await concessionService.grantsInYear(ctx, academicYear.id, [student.id], { dbc }));
  const today = await tenantToday(ctx.tenantId);
  const byStructure = Map.groupBy(live, invoice => invoice.feeStructureId);
  for (const [feeStructureId, invoices] of byStructure) {
    const structure = await feeStructureService.getById(ctx, feeStructureId);
    const plan = planFor(structure, installmentPlanId);
    if (plan.id === invoices[0].installmentPlanId) continue;
    const basis = await usageBasis(ctx, structure, academicYear, [student.id], { dbc });

    for (const invoice of invoices) {
      const cancelReason = `Installment plan changed to ${plan.name}`;
      await invoiceRepository.update(
        ctx.tenantId,
        invoice.id,
        { status: "CANCELLED", cancelledAt: new Date(), cancelReason },
        { dbc }
      );
      await postInvoice(ctx, invoice.id, "cancelled", { dbc, note: cancelReason });
      result.cancelled.push(invoice.invoiceNumber);
    }
    const horizon = invoices.map(i => i.dueDate).reduce(maxDate);
    const due = plan.installments.filter(i => i.dueDate <= horizon);
    for (const installment of due.length ? due : plan.installments.slice(0, 1)) {
      const invoice = await issueOne(
        ctx,
        {
          structure,
          plan,
          installment,
          studentId: student.id,
          concessions,
          academicYear,
          issueDate: today,
          notes: `Re-issued: installment plan changed to ${plan.name}`,
          basis
        },
        dbc
      );
      if (invoice) result.issued.push(invoice);
    }
  }
  return result;
};

/* Concessions changed, or the student's transport or hostel use (the student's plan row is
   locked by the caller): rebuild the lines of every invoice of the year with nothing paid.
   Invoices with money on them are never touched. A transport or hostel invoice whose period
   the student no longer uses is cancelled. -> invoice numbers that changed */
export const recalculateUnpaid = async (ctx, studentId, academicYearId, { dbc }) => {
  const unpaid = (await invoiceRepository.lockLiveForStudent(ctx.tenantId, studentId, academicYearId, { dbc })).filter(
    invoice => toMinor(invoice.amountPaid) === 0 && invoice.status !== "CARRIED_FORWARD"
  );
  if (!unpaid.length) return [];

  const concessions = concessionsOf(await concessionService.grantsInYear(ctx, academicYearId, [studentId], { dbc }));
  const structures = new Map();
  const changed = [];
  let academicYear;
  for (const invoice of unpaid.filter(i => i.feeStructureId)) {
    if (!structures.has(invoice.feeStructureId)) {
      const structure = await feeStructureService.getById(ctx, invoice.feeStructureId);
      academicYear ??= structure.kind === "CLASS" ? null : await academicYearService.findById(ctx, academicYearId);
      const basis = academicYear && (await usageBasis(ctx, structure, academicYear, [studentId], { dbc }));
      structures.set(invoice.feeStructureId, { structure, basis });
    }
    const { structure, basis } = structures.get(invoice.feeStructureId);
    const plan = structure.installmentPlans.find(p => p.id === invoice.installmentPlanId);
    const installment = plan.installments.find(i => i.id === invoice.planInstallmentId);
    const lines = buildLines(structure, plan, installment, concessions, basis, studentId);
    if (!lines.length) {
      const cancelReason = `No ${structure.kind === "TRANSPORT" ? "transport" : "hostel stay"} in ${installment.name}`;
      await invoiceRepository.update(
        ctx.tenantId,
        invoice.id,
        { status: "CANCELLED", cancelledAt: new Date(), cancelReason },
        { dbc }
      );
      await postInvoice(ctx, invoice.id, "cancelled", { dbc, note: cancelReason });
      changed.push(invoice.invoiceNumber);
      continue;
    }

    const current = await invoiceRepository.findById(ctx.tenantId, invoice.id, {
      with: { lines: { with: { concessions: true } } },
      dbc
    });
    if (signature(current.lines) === signature(lines)) continue;

    const { subtotal, discount, net } = amountsOf(lines);
    const total = fromMinor(toMinor(net) + toMinor(invoice.lateFee));
    await invoiceRepository.deleteLines(ctx.tenantId, invoice.id, { dbc });
    await invoiceRepository.insertLines(ctx.tenantId, invoice.id, lines, { dbc });
    await invoiceRepository.update(
      ctx.tenantId,
      invoice.id,
      { subtotal, discount, total, status: statusFor(total, 0) },
      { dbc }
    );
    await postInvoice(ctx, invoice.id, "recalculated", { dbc });
    changed.push(invoice.invoiceNumber);
  }
  return changed;
};
