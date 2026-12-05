import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { z } from "../../../../common/validation/zod.js";
import { date, id, optionalText } from "../../../../common/validation/schemas.js";
import { billingYear, openingBalanceService } from "../../../finance/invoices/index.js";
import { studentService } from "../../../users/students/index.js";
import { admissionNumberField, amount } from "./shared.js";

/* Opening fee balances (AUD-031): what each student owed in the old system when the school
   moved in. Each becomes one OPENING_BALANCE invoice in the chosen year ("Previous dues"),
   dated as of the balance and posted to opening balance equity, so the family sees it and pays
   it like any invoice and defaulter lists count it. One per student and year: a row for a
   student who already has that amount is skipped; a different amount is a row error (cancel
   the old one first). */

const FIELDS = [
  {
    field: "admissionNumber",
    label: "Admission number",
    required: true,
    synonyms: ["admission number", "admission no", "adm no", "admn no", "sr no", "scholar number"]
  },
  {
    field: "amount",
    label: "Amount due",
    required: true,
    synonyms: ["amount", "amount due", "balance", "dues", "arrears", "outstanding", "opening balance", "pending"]
  },
  {
    field: "dueDate",
    label: "Due date",
    synonyms: ["due date", "due on", "pay by"],
    hint: "Empty: the due date chosen for the import"
  },
  {
    field: "description",
    label: "Description",
    synonyms: ["description", "details", "remarks", "narration", "particulars"],
    hint: 'Empty: "Previous dues (opening balance)"'
  }
];

export const feeBalanceRowSchema = z.object({
  admissionNumber: admissionNumberField(),
  amount: amount(),
  dueDate: date().optional(),
  description: optionalText(200)
});

export const feeBalancesImport = {
  type: "FEE_BALANCES",
  slug: "fee-balances",
  label: "Opening fee balances",
  description: "What each student owed when the school moved in, billed as previous dues",
  permission: "finance",
  optionsDescription: [
    { option: "academicYearId", label: "Academic year the balances are billed in (default: the current year)" },
    { option: "asOfDate", label: "Date of the balances (default: today); the journal entries carry it" },
    { option: "dueDate", label: "Due date for rows without one (default: the date of the balances)" }
  ],
  fields: () => FIELDS,
  template: [
    ["admissionNumber", () => "ADM26-0001"],
    ["amount", () => "4500.00"],
    ["dueDate", () => ""],
    ["description", () => "Previous dues (opening balance)"]
  ],
  uploadOptions: z.object({ academicYearId: id().optional(), asOfDate: date().optional(), dueDate: date().optional() }),

  resolveOptions: async (ctx, { academicYearId, asOfDate, dueDate }) => {
    const year = await billingYear(ctx, academicYearId);
    const asOf = asOfDate ?? (await tenantToday(ctx.tenantId));
    if (dueDate && dueDate < asOf) throw unprocessable("dueDate cannot be before asOfDate");
    return { academicYearId: year.id, asOfDate: asOf, dueDate: dueDate ?? asOf };
  },

  rowSchema: () => feeBalanceRowSchema,

  load: async (ctx, options, rows) => {
    const students = await studentService.findByAdmissionNumbers(ctx, [...new Set(rows.map(r => r.admissionNumber))]);
    const byNumber = new Map(students.map(s => [s.admissionNumber, s]));
    return {
      byNumber,
      existing: await openingBalanceService.existing(
        ctx,
        options.academicYearId,
        students.map(s => s.id)
      ),
      year: await billingYear(ctx, options.academicYearId),
      fileStudents: new Map()
    };
  },

  check: (ctx, row, context, options, { rowNumber }) => {
    const student = context.byNumber.get(row.admissionNumber);
    if (!student) throw unprocessable(`No student has admission number ${row.admissionNumber}`);
    const dueDate = row.dueDate ?? options.dueDate;
    if (dueDate < options.asOfDate) throw unprocessable("dueDate cannot be before the date of the balances");
    const held = context.existing.get(student.id);
    if (held) {
      if (Math.round(Number(held.total) * 100) === Math.round(row.amount * 100))
        return { action: "SKIP", message: `Already brought in (${held.invoiceNumber}): skipped` };
      throw conflict(
        `Admission number ${row.admissionNumber} already has an opening balance of ${Number(held.total).toFixed(2)} (${held.invoiceNumber}); cancel it to bring a different amount`
      );
    }
    const above = context.fileStudents.get(student.id);
    if (above) throw conflict(`Admission number ${row.admissionNumber} is also on row ${above} of this file`);
    context.fileStudents.set(student.id, rowNumber);
    return { action: "CREATE", studentId: student.id, dueDate };
  },

  apply: async (ctx, row, plan, context, options) => {
    const invoice = await openingBalanceService.bring(ctx, {
      studentId: plan.studentId,
      academicYear: context.year,
      amount: row.amount,
      asOfDate: options.asOfDate,
      dueDate: plan.dueDate,
      description: row.description ?? "Previous dues (opening balance)"
    });
    context.existing.set(plan.studentId, invoice);
    return { amount: row.amount };
  },

  finish: async (_ctx, options, _context, applied) => ({
    openingBalances: {
      invoices: applied.length,
      total: Math.round(applied.reduce((sum, { result }) => sum + result.amount * 100, 0)) / 100,
      asOfDate: options.asOfDate
    }
  })
};
