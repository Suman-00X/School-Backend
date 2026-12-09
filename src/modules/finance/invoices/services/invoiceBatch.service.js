/* Issuing installment invoices: the lines of an installment, the students a structure covers,
   one invoice or a set-based batch inside the caller's transaction */
import { unprocessable } from "../../../../common/http/errors.js";
import { fromMinor, sum, toMinor } from "../../../../common/money/money.js";
import { enrollmentService } from "../../../academics/enrollments/index.js";
import { sectionService } from "../../../academics/sections/index.js";
import { concessionService } from "../../concessions/index.js";
import { installmentPlanService } from "../../installment-plans/index.js";
import { financePostings } from "../../ledger/index.js";
import { nextInvoiceNumber, nextInvoiceNumbers } from "../../shared/utils/codes.util.js";
import { annualFees, installmentLines, statusFor } from "../../shared/utils/invoiceMath.util.js";
import { invoiceRepository } from "../repositories/invoice.repository.js";
import { usageBasis, usageLines } from "./usageCharges.service.js";

/* The plan a student pays a structure by: their assigned plan when the structure
   offers it, else the structure's default */
export const planFor = (structure, assignedPlanId) =>
  structure.installmentPlans.find(p => p.id === assignedPlanId) ??
  structure.installmentPlans.find(p => p.id === structure.defaultInstallmentPlanId);

/* A student's grants as the concessions the math expects (oldest grant first) */
export const concessionsOf = grants => grants.map(grant => ({ ...grant.concession, grantId: grant.id }));

const byStudent = grants => {
  const map = new Map();
  for (const grant of grants) map.set(grant.studentId, [...(map.get(grant.studentId) ?? []), grant]);
  return map;
};

/* Lines of one installment for a student: gross, concessions (named) and net per fee head.
   A TRANSPORT or HOSTEL structure (basis set) bills the months the installment covers instead. */
export const buildLines = (structure, plan, installment, concessions, basis, studentId) => {
  if (basis) return usageLines(structure, plan, installment, concessions, basis, studentId);
  const shares = plan.installments.map(i => i.sharePercent);
  const index = plan.installments.findIndex(i => i.id === installment.id);
  return installmentLines(annualFees(structure.items, concessions), shares, index).map((line, k) => ({
    feeHeadId: line.feeHeadId,
    description: `${structure.items[k].feeHead.name} (${installment.name})`,
    amount: line.amount,
    discount: line.discount,
    netAmount: line.netAmount,
    concessions: line.concessions.map(c => ({
      concessionId: c.concession.id,
      studentConcessionId: c.concession.grantId,
      name: c.concession.name,
      amount: c.amount
    }))
  }));
};

export const amountsOf = lines => {
  const subtotal = sum(lines.map(l => l.amount));
  const discount = sum(lines.map(l => l.discount));
  return { subtotal, discount, net: fromMinor(toMinor(subtotal) - toMinor(discount)) };
};

/* Insert one invoice (inside the caller's transaction). null: nothing is due for it (a
   transport or hostel period the student did not use) */
export const issueOne = async (
  ctx,
  { structure, plan, installment, studentId, concessions, academicYear, issueDate, notes, basis },
  tx
) => {
  const lines = buildLines(structure, plan, installment, concessions, basis, studentId);
  if (!lines.length) return null;
  const { subtotal, discount, net } = amountsOf(lines);
  const invoice = await invoiceRepository.create(
    ctx.tenantId,
    {
      invoiceNumber: await nextInvoiceNumber(ctx.tenantId, academicYear.startDate, { dbc: tx }),
      studentId,
      academicYearId: academicYear.id,
      feeStructureId: structure.id,
      installmentPlanId: plan.id,
      planInstallmentId: installment.id,
      issueDate,
      dueDate: installment.dueDate,
      subtotal,
      discount,
      total: net,
      status: statusFor(net, 0),
      notes
    },
    { dbc: tx }
  );
  await invoiceRepository.insertLines(ctx.tenantId, invoice.id, lines, { dbc: tx });
  await financePostings.syncInvoice(ctx, { invoice, lines, kind: "issued", note: installment.name }, { dbc: tx });
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    studentId,
    installmentPlanId: plan.id,
    installment: installment.name,
    dueDate: invoice.dueDate,
    total: invoice.total
  };
};

/* Active students of the sections a structure covers (optionally one section, or some
   students): every section's roster in one query. A TRANSPORT or HOSTEL structure covers the
   students with assignments or allocations in the year (of its class or the section, when it
   has one), whether or not they are still enrolled. */
export const studentsCovered = async (ctx, structure, { sectionId, studentIds }, basis) => {
  if (basis && !structure.classId && !sectionId) {
    const users = [...basis.byStudent.keys()];
    if (!studentIds) return users;
    const strangers = studentIds.filter(id => !basis.byStudent.has(id));
    if (strangers.length) {
      throw unprocessable(
        `${strangers.length} of the students have no ${structure.kind === "TRANSPORT" ? "transport assignment" : "hostel allocation"} in this year`
      );
    }
    return studentIds;
  }
  let sections = await sectionService.findAllInYear(ctx, structure.academicYearId);
  if (structure.classId) sections = sections.filter(section => section.classId === structure.classId);
  if (sectionId) {
    sections = sections.filter(section => section.id === sectionId);
    if (!sections.length) throw unprocessable("The section is not covered by this fee structure");
  }
  const rosters = await enrollmentService.findRosters(
    ctx,
    sections.map(section => section.id)
  );
  let covered = new Set([...rosters.values()].flat().map(enrollment => enrollment.studentId));
  if (basis) covered = new Set([...covered].filter(id => basis.byStudent.has(id)));
  if (!studentIds) return [...covered];
  const missing = studentIds.filter(id => !covered.has(id));
  if (missing.length) {
    throw unprocessable(`${missing.length} of the students are not active in the sections this fee structure covers`);
  }
  return studentIds;
};

/* What a batch would issue, read inside the caller's transaction (with the students' plan rows
   locked): -> { planned: [{ studentId, plan, installment, lines, subtotal, discount, net }], skipped } */
export const planBatch = async (ctx, { structure, academicYear, students, through }, tx) => {
  const locked = await installmentPlanService.lockStudents(ctx, academicYear.id, students, { dbc: tx });
  const assigned = new Map(locked.map(row => [row.studentId, row.installmentPlanId]));
  const liveOf = Map.groupBy(
    await invoiceRepository.liveForStructure(ctx.tenantId, structure.id, students, { dbc: tx }),
    row => row.studentId
  );
  const grants = byStudent(await concessionService.grantsInYear(ctx, academicYear.id, students, { dbc: tx }));
  const basis = await usageBasis(ctx, structure, academicYear, students, { dbc: tx });

  const planned = [];
  let skipped = 0;
  for (const studentId of students) {
    const existing = liveOf.get(studentId) ?? [];
    const plan =
      structure.installmentPlans.find(p => p.id === existing[0]?.installmentPlanId) ??
      planFor(structure, assigned.get(studentId));
    const issued = new Set(existing.map(row => row.planInstallmentId));
    const concessions = concessionsOf(grants.get(studentId) ?? []);
    for (const installment of plan.installments.filter(i => i.dueDate <= through)) {
      if (issued.has(installment.id)) {
        skipped++;
        continue;
      }
      const lines = buildLines(structure, plan, installment, concessions, basis, studentId);
      if (!lines.length) continue;
      planned.push({ studentId, plan, installment, lines, ...amountsOf(lines) });
    }
  }
  return { planned, skipped };
};

/* Issue some students' installments due by `through`, inside the caller's transaction,
   set-based: a handful of statements per batch however many invoices (invoice numbers, the
   invoices, their lines, their concessions, the ledger entries and their lines each in one
   statement or a few). Plans and concessions are read under the students' locks, so a
   concurrent plan change or grant either sees these invoices or is seen by them. Installments
   already invoiced are skipped (and the database's unique index refuses a duplicate). A
   TRANSPORT or HOSTEL structure prices each installment from the batch's assignments or
   allocations, read in this transaction (usageCharges.service.js); an installment whose period
   a student did not use is not invoiced.
   -> { created: [{ id, invoiceNumber, studentId, installmentPlanId, installment, dueDate, total }], skipped } */
export const issueBatch = async (ctx, { structure, academicYear, students, through, issueDate, notes }, tx) => {
  const { planned, skipped } = await planBatch(ctx, { structure, academicYear, students, through }, tx);
  if (!planned.length) return { created: [], skipped };

  /* The numbers one by one would have been: the same, in the same order */
  const numbers = await nextInvoiceNumbers(ctx.tenantId, academicYear.startDate, planned.length, { dbc: tx });
  const inserted = [];
  for (let i = 0; i < planned.length; i += 1000) {
    inserted.push(
      ...(await invoiceRepository.createMany(
        ctx.tenantId,
        planned.slice(i, i + 1000).map(({ studentId, plan, installment, subtotal, discount, net }, k) => ({
          invoiceNumber: numbers[i + k],
          studentId,
          academicYearId: academicYear.id,
          feeStructureId: structure.id,
          installmentPlanId: plan.id,
          planInstallmentId: installment.id,
          issueDate,
          dueDate: installment.dueDate,
          subtotal,
          discount,
          total: net,
          status: statusFor(net, 0),
          notes
        })),
        { dbc: tx }
      ))
    );
  }
  const invoiceOf = new Map(inserted.map(invoice => [invoice.invoiceNumber, invoice]));
  const issued = planned.map((entry, i) => ({ ...entry, invoice: invoiceOf.get(numbers[i]) }));
  await invoiceRepository.insertLinesOfMany(
    ctx.tenantId,
    issued.map(({ invoice, lines }) => ({ invoiceId: invoice.id, lines })),
    { dbc: tx }
  );
  await financePostings.invoicesIssued(
    ctx,
    issued.map(({ invoice, lines, installment }) => ({ invoice, lines, note: installment.name })),
    { dbc: tx }
  );
  return {
    created: issued.map(({ invoice, studentId, plan, installment }) => ({
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      studentId,
      installmentPlanId: plan.id,
      installment: installment.name,
      dueDate: invoice.dueDate,
      total: invoice.total
    })),
    skipped
  };
};
