import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { installmentPlans, planInstallments, studentInstallmentPlans } from "../models/installmentPlan.schema.js";
import { FinanceStudentBrief } from "../../shared/validators/finance.responses.js";

/* What /api/v1/finance/installment-plans and /finance/plan-assignments answer (AUD-174) */
export const PlanInstallment = named("PlanInstallment", tableRow(planInstallments));

export const InstallmentPlan = named(
  "InstallmentPlan",
  tableRow(installmentPlans).extend({
    installments: z.array(PlanInstallment),
    installmentCount: z.number().int(),
    /* Invoices have been issued under it: its installments are frozen */
    inUse: z.boolean()
  })
);

/* A student's explicitly assigned plan for the year */
export const PlanAssignment = named(
  "PlanAssignment",
  tableRow(studentInstallmentPlans).extend({
    plan: z.object({ id: wire.id(), name: z.string() }),
    student: FinanceStudentBrief,
    assignedByName: z.string().nullable()
  })
);

const planChange = {
  /* null: each fee structure's default plan */
  installmentPlan: z.object({ id: wire.id(), name: z.string(), installmentCount: z.number().int() }).nullable(),
  /* Students whose plan changed */
  changed: z.number().int(),
  /* Unpaid invoices cancelled (their numbers) and those re-issued under the new plan */
  invoicesCancelled: z.array(z.string()),
  invoicesIssued: z.array(
    z.object({
      id: wire.id(),
      invoiceNumber: z.string(),
      studentId: wire.id(),
      installmentPlanId: wire.id(),
      /* The installment's name */
      installment: z.string(),
      dueDate: wire.date(),
      total: wire.money()
    })
  )
};

export const PlanAssigned = named(
  "PlanAssigned",
  z.object({ studentId: wire.id(), studentName: z.string(), ...planChange })
);

export const PlansAssigned = named(
  "PlansAssigned",
  z.object({
    students: z.number().int(),
    /* "Class 6 A", or null for a list of students */
    scope: z.string().nullable().optional(),
    ...planChange
  })
);

export const installmentPlanResponses = {
  one: InstallmentPlan,
  many: z.array(InstallmentPlan),
  assignments: z.array(PlanAssignment),
  assigned: PlanAssigned,
  assignedMany: PlansAssigned,
  removed: z.null()
};
