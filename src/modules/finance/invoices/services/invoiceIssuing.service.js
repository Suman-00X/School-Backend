import { eq } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { safeErrorMessage } from "../../../../common/http/errorHandler.middleware.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { enqueue } from "../../../../common/jobs/queue.js";
import { fromMinor, sum, toMinor } from "../../../../common/money/money.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { maxDate } from "../../../../common/utils/date.util.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { enrollmentService } from "../../../academics/enrollments/index.js";
import { sectionService } from "../../../academics/sections/index.js";
import { concessionService } from "../../concessions/index.js";
import { feeStructureService } from "../../fee-structures/index.js";
import { installmentPlanService } from "../../installment-plans/index.js";
import { financePostings } from "../../ledger/index.js";
import { nextInvoiceNumber, nextInvoiceNumbers } from "../../shared/utils/codes.util.js";
import { annualFees, installmentLines, statusFor } from "../../shared/utils/invoiceMath.util.js";
import { invoiceGenerationRuns } from "../models/invoiceGenerationRun.schema.js";
import { invoiceRepository } from "../repositories/invoice.repository.js";
import {
  invoiceGenerationRunRepository,
  invoiceGenerationRunSummaryRepository
} from "../repositories/invoiceGenerationRun.repository.js";
import { INVOICES_ISSUED } from "./invoice.service.js";
import { postInvoice } from "./invoicePosting.service.js";
import { usageBasis, usageLines } from "./usageCharges.service.js";

const nameOf = student => `${student?.user?.firstName ?? ""} ${student?.user?.lastName ?? ""}`.trim();

/* The plan a student pays a structure by: their assigned plan when the structure
   offers it, else the structure's default */
const planFor = (structure, assignedPlanId) =>
  structure.installmentPlans.find(p => p.id === assignedPlanId) ??
  structure.installmentPlans.find(p => p.id === structure.defaultInstallmentPlanId);

/* A student's grants as the concessions the math expects (oldest grant first) */
const concessionsOf = grants => grants.map(grant => ({ ...grant.concession, grantId: grant.id }));

const byStudent = grants => {
  const map = new Map();
  for (const grant of grants) map.set(grant.studentId, [...(map.get(grant.studentId) ?? []), grant]);
  return map;
};

/* Lines of one installment for a student: gross, concessions (named) and net per fee head.
   A TRANSPORT or HOSTEL structure (basis set) bills the months the installment covers instead. */
const buildLines = (structure, plan, installment, concessions, basis, studentId) => {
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

const amountsOf = lines => {
  const subtotal = sum(lines.map(l => l.amount));
  const discount = sum(lines.map(l => l.discount));
  return { subtotal, discount, net: fromMinor(toMinor(subtotal) - toMinor(discount)) };
};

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

/* Insert one invoice (inside the caller's transaction). null: nothing is due for it (a
   transport or hostel period the student did not use) */
const issueOne = async (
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
const studentsCovered = async (ctx, structure, { sectionId, studentIds }, basis) => {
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

/* The background job of a run (jobs/invoiceGeneration.job.js), by name: the job module
   imports this service */
export const GENERATE_INVOICES_JOB = "finance.generateInvoices";
const enqueueRun = data => enqueue(GENERATE_INVOICES_JOB, data);

/* Generations of more than inlineMaxStudents students run as a background job,
   batchStudents students per transaction (AUD-021); smaller ones in the request, as one
   batch. An object so tests can lower them. */
export const generationLimits = { inlineMaxStudents: 200, batchStudents: 200 };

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
const issueBatch = async (ctx, { structure, academicYear, students, through, issueDate, notes }, tx) => {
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

/* Invoices per installment plan: { [planId]: count } added to `into` */
const countByPlan = (created, into = {}) => {
  for (const invoice of created) into[invoice.installmentPlanId] = (into[invoice.installmentPlanId] ?? 0) + 1;
  return into;
};

/* -> [{ installmentPlanId, name, invoices }] in the structure's plan order */
const byPlanOf = (structure, counts) =>
  structure.installmentPlans
    .map(plan => ({ installmentPlanId: plan.id, name: plan.name, invoices: counts[plan.id] ?? 0 }))
    .filter(entry => entry.invoices);

const runView = (run, structure) => ({
  id: run.id,
  status: run.status,
  feeStructureId: run.feeStructureId,
  academicYearId: run.academicYearId,
  request: run.request,
  throughDate: run.throughDate,
  issueDate: run.issueDate,
  studentsTotal: run.studentsTotal,
  studentsDone: run.studentsDone,
  progress: run.studentsTotal ? Math.round((run.studentsDone / run.studentsTotal) * 1000) / 10 : 100,
  created: run.invoicesCreated,
  skipped: run.installmentsSkipped,
  byPlan: structure ? byPlanOf(structure, run.byPlan ?? {}) : null,
  error: run.error,
  createdBy: run.createdBy,
  createdAt: run.createdAt,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt
});

const loadRun = async (ctx, runId) => {
  const run = await invoiceGenerationRunRepository.findById(ctx.tenantId, runId);
  if (!run) throw notFound("Invoice generation run");
  return run;
};

/* The structure of a run (null when it was removed meanwhile) */
const structureOf = (ctx, feeStructureId) => feeStructureService.getById(ctx, feeStructureId).catch(() => null);

export const invoiceIssuingService = {
  /* Issue each covered student's installments due on or before `throughDate` (default:
     the whole year), scheduled by the student's own plan. Idempotent: installments
     already invoiced are skipped. A student keeps the plan their invoices from this
     structure were issued under; changing it goes through plan assignment.
     Up to generationLimits.inlineMaxStudents students (and not `background`): issued now, in one
     transaction -> { queued: false, runId, created, skipped, throughDate, byPlan, invoices }.
     More: a run is queued for the background job -> { queued: true, run } (AUD-021). */
  generate: async (
    ctx,
    { feeStructureId, sectionId, studentIds, throughDate, issueDate, notes, background = false }
  ) => {
    const structure = await feeStructureService.getById(ctx, feeStructureId);
    const academicYear = await academicYearService.findById(ctx, structure.academicYearId);
    /* Arrears stay payable, but a closed year is not billed again (AR-E1-2) */
    if (academicYear.archivedAt) {
      throw conflict(
        `Academic year ${academicYear.yearName} is archived, so no new invoices are issued for it. Its existing invoices can still be paid.`
      );
    }
    const basis = await usageBasis(ctx, structure, academicYear);
    const students = (await studentsCovered(ctx, structure, { sectionId, studentIds }, basis)).sort();
    const through = throughDate ?? academicYear.endDate;
    const issuedOn = issueDate ?? (await tenantToday(ctx.tenantId));
    const runValues = {
      feeStructureId: structure.id,
      academicYearId: academicYear.id,
      request: { sectionId: sectionId ?? null, studentIds: studentIds ?? null, throughDate, issueDate, notes },
      studentIds: students,
      throughDate: through,
      issueDate: issuedOn,
      studentsTotal: students.length,
      createdBy: ctx.userId ?? null
    };

    if (background || students.length > generationLimits.inlineMaxStudents) {
      try {
        const run = await transaction(async tx => {
          const queued = await invoiceGenerationRunRepository.create(
            ctx.tenantId,
            { ...runValues, status: "QUEUED" },
            { dbc: tx }
          );
          /* Through the school's outbox, in this transaction: the job exists exactly when the run does */
          await enqueueRun({ tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, runId: queued.id });
          return queued;
        });
        return { queued: true, run: runView(run, structure) };
      } catch (error) {
        if (error?.cause?.code === "23505" || error?.code === "23505") {
          throw conflict(
            `Invoices for ${structure.name} are already being generated. Wait for that run to finish; it skips what is already invoiced.`
          );
        }
        throw error;
      }
    }

    const result = await transaction(async tx => {
      const issued = await issueBatch(
        ctx,
        { structure, academicYear, students, through, issueDate: issuedOn, notes },
        tx
      );
      const now = new Date();
      const run = await invoiceGenerationRunRepository.create(
        ctx.tenantId,
        {
          ...runValues,
          status: "COMPLETED",
          studentsDone: students.length,
          invoicesCreated: issued.created.length,
          installmentsSkipped: issued.skipped,
          byPlan: countByPlan(issued.created),
          startedAt: now,
          finishedAt: now
        },
        { dbc: tx }
      );
      return { ...issued, run };
    });

    if (result.created.length) {
      await publish(INVOICES_ISSUED, { tenantId: ctx.tenantId, invoiceIds: result.created.map(i => i.id) });
    }
    return {
      queued: false,
      runId: result.run.id,
      created: result.created.length,
      skipped: result.skipped,
      throughDate: through,
      byPlan: byPlanOf(structure, countByPlan(result.created)),
      invoices: result.created
    };
  },

  /* The background job's work for one run: batch after batch, each batch and the run's
     progress in one transaction, so a run that stopped (a failure, a restart) resumes after
     its last committed batch. info.final: the job's last attempt (a failure then marks the
     run FAILED). Idempotent: a finished run is left alone. */
  runGeneration: async ({ tenantId, userId, role, runId }, { final = true } = {}) => {
    const ctx = { tenantId, userId, role };
    const run = await invoiceGenerationRunRepository.findById(tenantId, runId);
    if (!run || run.status === "COMPLETED" || run.status === "FAILED") return;
    try {
      if (run.status === "QUEUED") {
        await invoiceGenerationRunRepository.update(tenantId, runId, { status: "RUNNING", startedAt: new Date() });
      }
      const structure = await feeStructureService.getById(ctx, run.feeStructureId);
      const academicYear = await academicYearService.findById(ctx, run.academicYearId);
      if (academicYear.archivedAt) {
        throw conflict(`Academic year ${academicYear.yearName} was archived; no new invoices are issued for it`);
      }
      const notes = run.request?.notes;
      for (;;) {
        const batch = await transaction(async tx => {
          const current = await invoiceGenerationRunRepository.lockById(tenantId, runId, { dbc: tx });
          if (!current || current.studentsDone >= current.studentsTotal) return null;
          const students = current.studentIds.slice(
            current.studentsDone,
            current.studentsDone + generationLimits.batchStudents
          );
          const issued = await issueBatch(
            ctx,
            { structure, academicYear, students, through: current.throughDate, issueDate: current.issueDate, notes },
            tx
          );
          await invoiceGenerationRunRepository.update(
            tenantId,
            runId,
            {
              studentsDone: current.studentsDone + students.length,
              invoicesCreated: current.invoicesCreated + issued.created.length,
              installmentsSkipped: current.installmentsSkipped + issued.skipped,
              byPlan: countByPlan(issued.created, { ...current.byPlan })
            },
            { dbc: tx }
          );
          return issued;
        });
        if (!batch) break;
        if (batch.created.length) {
          await publish(INVOICES_ISSUED, { tenantId, invoiceIds: batch.created.map(i => i.id) });
        }
      }
      await invoiceGenerationRunRepository.update(tenantId, runId, {
        status: "COMPLETED",
        finishedAt: new Date(),
        error: null
      });
    } catch (error) {
      if (final) {
        await invoiceGenerationRunRepository.update(tenantId, runId, {
          status: "FAILED",
          finishedAt: new Date(),
          error: safeErrorMessage(error)
        });
      }
      throw error;
    }
  },

  /* A run and its progress */
  getRun: async (ctx, runId) => {
    const run = await loadRun(ctx, runId);
    return runView(run, await structureOf(ctx, run.feeStructureId));
  },

  /* The school's runs, newest first (optionally of one structure) */
  listRuns: async (ctx, { page, limit, feeStructureId, status }) => {
    const result = await invoiceGenerationRunSummaryRepository.list(ctx.tenantId, {
      page,
      limit,
      conditions: [
        feeStructureId && eq(invoiceGenerationRuns.feeStructureId, feeStructureId),
        status && eq(invoiceGenerationRuns.status, status)
      ].filter(Boolean)
    });
    const structures = new Map();
    for (const id of new Set(result.rows.map(run => run.feeStructureId)))
      structures.set(id, await structureOf(ctx, id));
    return { ...result, rows: result.rows.map(run => runView(run, structures.get(run.feeStructureId))) };
  },

  /* A student's plan for the year is changing (their plan row is locked by the caller).
     Refused once any invoice of the year has money on it. Otherwise each structure's
     unpaid invoices under the old plan are cancelled and the new plan's installments
     due by the latest cancelled due date (at least its first) are issued instead. */
  rescheduleForPlanChange: async (ctx, { student, academicYear, installmentPlanId }, { dbc }) => {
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

    const concessions = concessionsOf(
      await concessionService.grantsInYear(ctx, academicYear.id, [student.id], { dbc })
    );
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
  },

  /* Concessions changed, or the student's transport or hostel use (the student's plan row is
     locked by the caller): rebuild the lines of every invoice of the year with nothing paid.
     Invoices with money on them are never touched. A transport or hostel invoice whose period
     the student no longer uses is cancelled. -> invoice numbers that changed */
  recalculateUnpaid: async (ctx, studentId, academicYearId, { dbc }) => {
    const unpaid = (
      await invoiceRepository.lockLiveForStudent(ctx.tenantId, studentId, academicYearId, { dbc })
    ).filter(invoice => toMinor(invoice.amountPaid) === 0 && invoice.status !== "CARRIED_FORWARD");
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
  }
};
