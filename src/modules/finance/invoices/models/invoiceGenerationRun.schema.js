import { sql } from "drizzle-orm";
import { date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/index.js";
import { academicYears } from "../../../academics/academic-years/models/index.js";
import { feeStructures } from "../../fee-structures/models/feeStructure.schema.js";
import { INVOICE_RUN_STATUSES } from "../../shared/constants/finance.constants.js";

export const invoiceRunStatus = pgEnum("invoice_run_status", INVOICE_RUN_STATUSES);

/* One bulk generation of invoices (POST /finance/invoices/generation, AUD-021). A small one
   runs inside the request and is stored COMPLETED; a large one is QUEUED for a background job
   that issues `studentIds` in batches, each batch in a transaction of its own together with
   the progress here (students_done), so a run that stops resumes where it stopped and never
   issues an installment twice. One run per fee structure is queued or running at a time. */
export const invoiceGenerationRuns = pgTable(
  "invoice_generation_runs",
  {
    ...baseColumns(),
    feeStructureId: uuid("fee_structure_id")
      .notNull()
      .references(() => feeStructures.id),
    academicYearId: uuid("academic_year_id")
      .notNull()
      .references(() => academicYears.id),
    status: invoiceRunStatus("status").notNull().default("QUEUED"),
    /* What was asked: { sectionId, studentIds, throughDate, issueDate, notes } */
    request: jsonb("request").notNull(),
    /* The students covered when the run was asked for, in the order they are issued */
    studentIds: jsonb("student_ids").notNull(),
    throughDate: date("through_date").notNull(),
    issueDate: date("issue_date").notNull(),
    studentsTotal: integer("students_total").notNull().default(0),
    studentsDone: integer("students_done").notNull().default(0),
    invoicesCreated: integer("invoices_created").notNull().default(0),
    installmentsSkipped: integer("installments_skipped").notNull().default(0),
    /* Invoices issued per installment plan: { [installmentPlanId]: count } */
    byPlan: jsonb("by_plan").notNull().default({}),
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true })
  },
  t => [
    index("invoice_generation_runs_structure_idx").on(t.feeStructureId, t.createdAt),
    uniqueIndex("invoice_generation_runs_one_open_uq")
      .on(t.feeStructureId)
      .where(sql`${t.status} IN ('QUEUED', 'RUNNING')`),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("invoice_generation_runs_academic_year_idx").on(t.academicYearId)
  ]
);
