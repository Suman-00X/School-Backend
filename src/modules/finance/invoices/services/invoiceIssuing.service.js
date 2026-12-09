import { eq } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { safeErrorMessage } from "../../../../common/http/errorHandler.middleware.js";
import { conflict, notFound } from "../../../../common/http/errors.js";
import { enqueue } from "../../../../common/jobs/queue.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { feeStructureService } from "../../fee-structures/index.js";
import { invoiceGenerationRuns } from "../models/invoiceGenerationRun.schema.js";
import {
  invoiceGenerationRunRepository,
  invoiceGenerationRunSummaryRepository
} from "../repositories/invoiceGenerationRun.repository.js";
import { INVOICES_ISSUED } from "./invoice.service.js";
import { sum } from "../../../../common/money/money.js";
import { issueBatch, planBatch, studentsCovered } from "./invoiceBatch.service.js";
import { recalculateUnpaid, rescheduleForPlanChange } from "./invoiceRebuild.service.js";
import { usageBasis } from "./usageCharges.service.js";

/* The background job of a run (jobs/invoiceGeneration.job.js), by name: the job module
   imports this service */
export const GENERATE_INVOICES_JOB = "finance.generateInvoices";
const enqueueRun = data => enqueue(GENERATE_INVOICES_JOB, data);

/* Generations of more than inlineMaxStudents students run as a background job,
   batchStudents students per transaction (AUD-021); smaller ones in the request, as one
   batch. An object so tests can lower them. */
export const generationLimits = { inlineMaxStudents: 200, batchStudents: 200 };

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

/* A dry run's answer: how many students and invoices, and the total, of what would be issued */
const previewOf = (structure, students, { planned, skipped }, through) => {
  const perStudent = Map.groupBy(planned, entry => entry.studentId);
  const counts = new Set([...perStudent.values()].map(list => list.length));
  return {
    dryRun: true,
    students: students.length,
    studentsBilled: perStudent.size,
    invoices: planned.length,
    installmentsEach: counts.size === 1 ? [...counts][0] : null,
    skipped,
    total: sum(planned.map(entry => entry.net)),
    throughDate: through,
    byPlan: byPlanOf(structure, countByPlan(planned.map(entry => ({ installmentPlanId: entry.plan.id }))))
  };
};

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
     More: a run is queued for the background job -> { queued: true, run } (AUD-021).
     dryRun: only the counts and total of what would be issued, nothing written (U7). */
  generate: async (
    ctx,
    { feeStructureId, sectionId, studentIds, throughDate, issueDate, notes, background = false, dryRun = false }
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

    if (dryRun) {
      /* Read the way a batch reads (its locks end with this transaction); nothing is written */
      const plan = await transaction(tx => planBatch(ctx, { structure, academicYear, students, through }, tx));
      return previewOf(structure, students, plan, through);
    }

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

  /* A plan change or a recalculation of a student's unpaid invoices (invoiceRebuild.service.js) */
  rescheduleForPlanChange,
  recalculateUnpaid
};
