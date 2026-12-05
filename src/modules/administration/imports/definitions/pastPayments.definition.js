import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { z } from "../../../../common/validation/zod.js";
import { date, optionalText } from "../../../../common/validation/schemas.js";
import { pastPaymentKey, pastPaymentService } from "../../../finance/past-payments/index.js";
import { studentService } from "../../../users/students/index.js";
import { admissionNumberField, amount } from "./shared.js";

/* Payments made before the school moved in (AUD-031), for reference: shown on the student's
   fee account and statement, never posted to the books (what is still owed comes in as an
   opening balance) and never changed. The same student, date, amount and old receipt number is
   the same payment: importing it again is skipped. */

const FIELDS = [
  {
    field: "admissionNumber",
    label: "Admission number",
    required: true,
    synonyms: ["admission number", "admission no", "adm no", "admn no", "sr no", "scholar number"]
  },
  {
    field: "paidOn",
    label: "Date paid",
    required: true,
    synonyms: ["paid on", "date paid", "payment date", "date", "receipt date"]
  },
  { field: "amount", label: "Amount", required: true, synonyms: ["amount", "amount paid", "paid", "received"] },
  {
    field: "receiptNumber",
    label: "Receipt number",
    synonyms: ["receipt number", "receipt no", "receipt", "voucher no", "reference"]
  },
  { field: "method", label: "Method", synonyms: ["method", "mode", "payment mode", "payment method"] },
  {
    field: "description",
    label: "Description",
    synonyms: ["description", "details", "remarks", "narration", "particulars", "fee head"]
  }
];

export const pastPaymentRowSchema = z.object({
  admissionNumber: admissionNumberField(),
  paidOn: date().refine(value => value >= "1990-01-01", "must be on or after 1990-01-01"),
  amount: amount(),
  receiptNumber: optionalText(50),
  method: optionalText(50),
  description: optionalText(200)
});

export const pastPaymentsImport = {
  type: "PAST_PAYMENTS",
  slug: "past-payments",
  label: "Past payments",
  description: "Payments made before the school moved in, kept for reference on each student's fee account",
  permission: "finance",
  fields: () => FIELDS,
  template: [
    ["admissionNumber", () => "ADM26-0001"],
    ["paidOn", today => `${Number(today.slice(0, 4)) - 1}-07-10`],
    ["amount", () => "12500.00"],
    ["receiptNumber", () => "R/2025/0911"],
    ["method", () => "Cash"],
    ["description", () => "Term 1 fees"]
  ],
  uploadOptions: z.object({}),
  resolveOptions: async () => ({}),
  rowSchema: () => pastPaymentRowSchema,

  load: async (ctx, _options, rows) => {
    const students = await studentService.findByAdmissionNumbers(ctx, [...new Set(rows.map(r => r.admissionNumber))]);
    const byNumber = new Map(students.map(s => [s.admissionNumber, s]));
    const keys = rows
      .filter(r => byNumber.has(r.admissionNumber))
      .map(r => pastPaymentKey({ ...r, studentId: byNumber.get(r.admissionNumber).id }));
    return {
      byNumber,
      recorded: await pastPaymentService.existingKeys(ctx, keys),
      today: await tenantToday(ctx.tenantId),
      fileKeys: new Map()
    };
  },

  check: (ctx, row, context, _options, { rowNumber }) => {
    const student = context.byNumber.get(row.admissionNumber);
    if (!student) throw unprocessable(`No student has admission number ${row.admissionNumber}`);
    if (row.paidOn > context.today) throw unprocessable("paidOn cannot be in the future");
    const key = pastPaymentKey({ ...row, studentId: student.id });
    if (context.recorded.has(key)) return { action: "SKIP", message: "Already recorded: skipped" };
    const above = context.fileKeys.get(key);
    if (above) throw conflict(`The same payment is also on row ${above} of this file`);
    context.fileKeys.set(key, rowNumber);
    return { action: "CREATE", studentId: student.id, key };
  },

  apply: async (ctx, row, plan, context) => {
    await pastPaymentService.record(ctx, { ...row, studentId: plan.studentId });
    context.recorded.add(plan.key);
    return { amount: row.amount };
  },

  finish: async (_ctx, _options, _context, applied) => ({
    pastPayments: {
      recorded: applied.length,
      total: Math.round(applied.reduce((sum, { result }) => sum + result.amount * 100, 0)) / 100
    }
  })
};
