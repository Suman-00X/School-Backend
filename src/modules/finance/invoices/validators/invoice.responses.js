import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import {
  CONCESSION_CATEGORIES,
  CONCESSION_TYPES,
  CREDIT_ENTRY_TYPES,
  INVOICE_KINDS,
  INVOICE_LINE_TYPES,
  INVOICE_RUN_STATUSES,
  INVOICE_STATUSES
} from "../../shared/constants/finance.constants.js";
import { FinanceStudentBrief } from "../../shared/validators/finance.responses.js";
import {
  FamilyPayment,
  FamilyRefund,
  PaymentRecord,
  PaymentRefundRecord
} from "../../payments/validators/payment.responses.js";

/* What /api/v1/finance/invoices and /finance/students/:studentId/statement answer (AUD-174) */

const invoiceFields = {
  invoiceNumber: z.string(),
  studentId: wire.id(),
  academicYearId: wire.id(),
  kind: z.enum(INVOICE_KINDS),
  /* The structure, plan and installment billed: set for STRUCTURE invoices only */
  feeStructureId: wire.id().nullable(),
  installmentPlanId: wire.id().nullable(),
  planInstallmentId: wire.id().nullable(),
  /* CARRIED_FORWARD: the later year's arrears invoice that took over the balance */
  carriedForwardToInvoiceId: wire.id().nullable(),
  issueDate: wire.date(),
  dueDate: wire.date(),
  /* Gross of the lines */
  subtotal: wire.money(),
  /* Concessions on the lines */
  discount: wire.money(),
  lateFee: wire.money(),
  /* subtotal - discount + lateFee */
  total: wire.money(),
  amountPaid: wire.money(),
  /* total - amountPaid */
  balance: wire.money(),
  status: z.enum(INVOICE_STATUSES),
  notes: z.string().nullable(),
  cancelledAt: wire.dateTime().nullable(),
  cancelReason: z.string().nullable(),
  lateFeeWaivedAt: wire.dateTime().nullable(),
  lateFeeWaivedBy: wire.id().nullable(),
  /* Kept once waived (no late fee is charged after a waiver) */
  lateFeeWaivedAmount: wire.money(),
  lateFeeWaiverReason: z.string().nullable()
};

/* A concession and what it took off, on a line or over a whole invoice */
export const InvoiceConcession = named(
  "InvoiceConcession",
  z.object({ concessionId: wire.id(), name: z.string(), amount: wire.money() })
);

/* One fee head of an invoice: gross, concessions and net */
export const InvoiceLine = named(
  "InvoiceLine",
  record({
    invoiceId: wire.id(),
    feeHeadId: wire.id(),
    description: z.string(),
    /* FEE: a fee head's charge; OPENING_BALANCE / PREVIOUS_DUES: dues brought in or carried */
    lineType: z.enum(INVOICE_LINE_TYPES),
    /* PREVIOUS_DUES: the invoice whose unpaid balance this line carries */
    carriedFromInvoiceId: wire.id().nullable(),
    amount: wire.money(),
    discount: wire.money(),
    netAmount: wire.money(),
    feeHead: z.object({ id: wire.id(), name: z.string(), code: z.string() }),
    concessions: z.array(InvoiceConcession)
  })
);

/* GET /finance/invoices rows (and invoices on a statement) */
export const Invoice = named(
  "Invoice",
  record({
    ...invoiceFields,
    lines: z.array(InvoiceLine),
    installment: z
      .object({
        id: wire.id(),
        name: z.string(),
        sequence: z.number().int(),
        dueDate: wire.date(),
        sharePercent: z.number()
      })
      .nullable(),
    plan: z.object({ id: wire.id(), name: z.string() }).nullable(),
    structure: z.object({ id: wire.id(), name: z.string() }).nullable(),
    student: FinanceStudentBrief,
    /* Open and past its due date at the school */
    isOverdue: z.boolean(),
    /* The concessions applied, totalled over the lines */
    concessions: z.array(InvoiceConcession),
    lateFeeWaiver: z
      .object({
        amount: wire.money(),
        reason: z.string().nullable(),
        waivedAt: wire.dateTime(),
        waivedBy: wire.id().nullable(),
        waivedByName: z.string().nullable().optional().describe("On a single invoice only")
      })
      .nullable()
  })
);

/* A line of a student's credit: money kept, used on an invoice, paid back or put back */
export const StudentCreditEntry = named(
  "StudentCreditEntry",
  record({
    studentId: wire.id(),
    entryType: z.enum(CREDIT_ENTRY_TYPES),
    amount: wire.money(),
    /* OVERPAYMENT: the payment it came from */
    paymentId: wire.id().nullable(),
    /* APPLIED: the invoice it paid */
    invoiceId: wire.id().nullable(),
    /* REFUNDED: how it was paid back */
    method: z.string().nullable(),
    reference: z.string().nullable(),
    notes: z.string().nullable(),
    createdBy: wire.id().nullable(),
    invoice: z.object({ id: wire.id(), invoiceNumber: z.string() }).nullable().optional().describe("On statements only")
  })
);

/* GET /finance/invoices/:invoiceId: with its payments and the credit used on it */
export const InvoiceDetail = named(
  "InvoiceDetail",
  Invoice.extend({ payments: z.array(PaymentRecord), creditApplications: z.array(StudentCreditEntry) })
);

/* A cancelled invoice (without lines) */
export const CancelledInvoice = named(
  "CancelledInvoice",
  record({
    ...invoiceFields,
    /* An arrears invoice cancelled: the numbers of the invoices whose dues are open again */
    reopenedInvoices: z.array(z.string()).optional()
  })
);

const planCount = z.object({ installmentPlanId: wire.id(), name: z.string(), invoices: z.number().int() });

/* A bulk generation of invoices and its progress */
export const InvoiceGenerationRun = named(
  "InvoiceGenerationRun",
  z.object({
    id: wire.id(),
    status: z.enum(INVOICE_RUN_STATUSES),
    feeStructureId: wire.id(),
    academicYearId: wire.id(),
    /* What was asked (as stored with the run; a field not asked for may be missing) */
    request: z.object({
      sectionId: wire.id().nullable().optional(),
      studentIds: z.array(wire.id()).nullable().optional(),
      throughDate: wire.date().optional(),
      issueDate: wire.date().optional(),
      notes: z.string().optional()
    }),
    throughDate: wire.date(),
    issueDate: wire.date(),
    studentsTotal: z.number().int(),
    studentsDone: z.number().int(),
    /* Percent of the students done */
    progress: z.number(),
    created: z.number().int(),
    skipped: z.number().int(),
    /* Invoices per installment plan (null: the structure was removed) */
    byPlan: z.array(planCount).nullable(),
    error: z.string().nullable(),
    createdBy: wire.id().nullable(),
    createdAt: wire.dateTime(),
    startedAt: wire.dateTime().nullable(),
    finishedAt: wire.dateTime().nullable()
  })
);

/* Issued in the request (201) */
export const InvoiceGenerationResult = named(
  "InvoiceGenerationResult",
  z.object({
    runId: wire.id(),
    created: z.number().int(),
    /* Installments already invoiced */
    skipped: z.number().int(),
    throughDate: wire.date(),
    byPlan: z.array(planCount),
    invoices: z.array(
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
  })
);

/* Ad hoc charges: one invoice per student */
export const InvoiceChargeResult = named(
  "InvoiceChargeResult",
  z.object({
    created: z.number().int(),
    academicYearId: wire.id(),
    invoices: z.array(
      z.object({
        id: wire.id(),
        invoiceNumber: z.string(),
        studentId: wire.id(),
        dueDate: wire.date(),
        total: wire.money()
      })
    )
  })
);

const carriedInvoice = z.object({
  id: wire.id(),
  invoiceNumber: z.string(),
  dueDate: wire.date(),
  balance: wire.money()
});

/* Year end: what was (or, dry run, would be) carried into the later year */
/* POST /finance/invoices/generation with dryRun: what would be issued, nothing written (U7) */
export const InvoiceGenerationPreview = named(
  "InvoiceGenerationPreview",
  z.object({
    dryRun: z.literal(true),
    /* The students the structure covers for this request */
    students: z.number().int(),
    /* Of them, those with at least one invoice to issue */
    studentsBilled: z.number().int(),
    invoices: z.number().int(),
    /* Invoices per billed student when it is the same for all of them, else null */
    installmentsEach: z.number().int().nullable(),
    /* Installments already invoiced */
    skipped: z.number().int(),
    total: wire.money(),
    throughDate: wire.date(),
    byPlan: z.array(planCount)
  })
);

export const InvoiceCarryForwardResult = named(
  "InvoiceCarryForwardResult",
  z.object({
    fromAcademicYearId: wire.id(),
    toAcademicYearId: wire.id(),
    students: z.number().int(),
    invoices: z.number().int(),
    total: wire.money(),
    dryRun: z.boolean(),
    carried: z.array(
      z.object({
        studentId: wire.id(),
        studentName: z.string(),
        admissionNumber: z.string().nullable(),
        invoices: z.array(carriedInvoice),
        amount: wire.money(),
        /* Not on a dry run */
        arrearsInvoice: z.object({ id: wire.id(), invoiceNumber: z.string(), dueDate: wire.date() }).optional()
      })
    )
  })
);

/* A concession granted to the student in the year */
export const FeeStatementConcession = named(
  "FeeStatementConcession",
  z.object({
    grantId: wire.id(),
    concessionId: wire.id(),
    name: z.string(),
    category: z.enum(CONCESSION_CATEGORIES),
    concessionType: z.enum(CONCESSION_TYPES),
    /* A percent or an amount, by concessionType */
    value: z.number(),
    reason: z.string().nullable(),
    /* Taken off this year's live invoices so far */
    amount: wire.money()
  })
);

/* Paid before the school moved in (AUD-031) */
export const PastFeePayment = named(
  "PastFeePayment",
  z.object({
    id: wire.id(),
    paidOn: wire.date(),
    amount: wire.money(),
    receiptNumber: z.string().nullable(),
    method: z.string().nullable(),
    description: z.string().nullable()
  })
);

/* Everything a student owes and paid in a year */
export const FeeStatement = named(
  "FeeStatement",
  z.object({
    studentId: wire.id(),
    academicYearId: wire.id(),
    /* The school's currency */
    currency: z.string(),
    /* null: each fee structure's default plan */
    installmentPlan: z.object({ id: wire.id(), name: z.string(), installmentCount: z.number().int() }).nullable(),
    concessions: z.array(FeeStatementConcession),
    /* Over the year's live (not cancelled) invoices */
    totals: z.object({
      gross: wire.money(),
      concessions: wire.money(),
      lateFees: wire.money(),
      lateFeesWaived: wire.money(),
      billed: wire.money(),
      /* Net of refunds */
      paid: wire.money(),
      refunded: wire.money(),
      balance: wire.money(),
      /* Dues moved into a later year (owed there) */
      carriedForward: wire.money(),
      overdue: wire.money()
    }),
    credit: z.object({ balance: wire.money() }),
    /* Cancelled ones too */
    invoices: z.array(Invoice),
    /* Successful payments on the year's invoices */
    payments: z.array(PaymentRecord),
    refunds: z.array(PaymentRefundRecord),
    creditEntries: z.array(StudentCreditEntry),
    /* For reference, not part of the totals */
    pastPayments: z.array(PastFeePayment)
  })
);

/* What a family sees (portal; AR-CQF-1): no staff identities, staff notes or internal ids */
export const FamilyCreditEntry = named(
  "FamilyCreditEntry",
  z.object({
    id: wire.id(),
    createdAt: wire.dateTime(),
    entryType: z.enum(CREDIT_ENTRY_TYPES),
    amount: wire.money(),
    paymentId: wire.id().nullable(),
    invoiceId: wire.id().nullable(),
    method: z.string().nullable(),
    reference: z.string().nullable(),
    invoice: z.object({ id: wire.id(), invoiceNumber: z.string() }).nullable().optional().describe("On statements only")
  })
);

export const FamilyInvoice = named(
  "FamilyInvoice",
  z.object({
    id: wire.id(),
    createdAt: wire.dateTime(),
    invoiceNumber: z.string(),
    studentId: wire.id(),
    academicYearId: wire.id(),
    kind: z.enum(INVOICE_KINDS),
    carriedForwardToInvoiceId: wire.id().nullable(),
    issueDate: wire.date(),
    dueDate: wire.date(),
    subtotal: wire.money(),
    discount: wire.money(),
    lateFee: wire.money(),
    total: wire.money(),
    amountPaid: wire.money(),
    balance: wire.money(),
    status: z.enum(INVOICE_STATUSES),
    /* Printed on the invoice */
    notes: z.string().nullable(),
    cancelledAt: wire.dateTime().nullable(),
    cancelReason: z.string().nullable(),
    lines: z.array(
      z.object({
        id: wire.id(),
        description: z.string(),
        lineType: z.enum(INVOICE_LINE_TYPES),
        carriedFromInvoiceId: wire.id().nullable(),
        amount: wire.money(),
        discount: wire.money(),
        netAmount: wire.money(),
        feeHead: z.object({ id: wire.id(), name: z.string(), code: z.string() }),
        concessions: z.array(InvoiceConcession)
      })
    ),
    installment: Invoice.shape.installment,
    plan: Invoice.shape.plan,
    structure: Invoice.shape.structure,
    student: FinanceStudentBrief,
    isOverdue: z.boolean(),
    concessions: z.array(InvoiceConcession),
    lateFeeWaiver: z
      .object({ amount: wire.money(), reason: z.string().nullable(), waivedAt: wire.dateTime() })
      .nullable()
  })
);

export const FamilyInvoiceDetail = named(
  "FamilyInvoiceDetail",
  FamilyInvoice.extend({ payments: z.array(FamilyPayment), creditApplications: z.array(FamilyCreditEntry) })
);

export const FamilyFeeStatement = named(
  "FamilyFeeStatement",
  FeeStatement.extend({
    invoices: z.array(FamilyInvoice),
    /* Successful payments on the year's invoices */
    payments: z.array(FamilyPayment),
    /* Approved ones only: PENDING, PROCESSED, FAILED */
    refunds: z.array(FamilyRefund),
    creditEntries: z.array(FamilyCreditEntry)
  })
);

export const invoiceResponses = {
  one: Invoice,
  detail: InvoiceDetail,
  many: z.array(Invoice),
  cancelled: CancelledInvoice,
  /* 201 issued in the request, or 202 with the run when queued */
  generation: z.union([InvoiceGenerationResult, InvoiceGenerationRun, InvoiceGenerationPreview]),
  run: InvoiceGenerationRun,
  runs: z.array(InvoiceGenerationRun),
  charge: InvoiceChargeResult,
  carryForward: InvoiceCarryForwardResult,
  statement: FeeStatement
};
