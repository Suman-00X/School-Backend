import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import {
  PAYROLL_RUN_STATUSES,
  SALARY_CALCULATIONS,
  SALARY_COMPONENT_KINDS
} from "../../shared/constants/hr.constants.js";
import { HrPerson, StaffAttendanceCounts } from "../../shared/validators/hr.responses.js";
import {
  employeeSalaries,
  employeeSalaryLines,
  payrollRuns,
  payslips,
  salaryComponents
} from "../models/payroll.schema.js";

/* What /api/v1/hr/salary-components, /hr/employee-salaries, /hr/payroll-runs, /hr/payslips
   and /hr/me/payslips answer (AUD-174). Months are "2026-09" */

export const SalaryComponent = named("SalaryComponent", tableRow(salaryComponents));

/* Lists and the detail: usedInRevisions, the revisions using it (one in use can't be removed) */
export const SalaryComponentUsage = named(
  "SalaryComponentUsage",
  SalaryComponent.extend({ usedInRevisions: z.number().int() })
);

const RunRef = z.object({ id: wire.id(), month: z.string(), status: z.enum(PAYROLL_RUN_STATUSES) });

/* One finalized month of an arrears working: its payslip under the new salary (due) against
   what it paid */
export const ArrearsMonth = named(
  "ArrearsMonth",
  z.object({
    month: z.string(),
    payslipNumber: z.string().nullable(),
    dueGross: wire.money(),
    paidGross: wire.money(),
    dueDeductions: wire.money(),
    paidDeductions: wire.money()
  })
);

/* Arrears as computed for a revision: earning − deduction = amount paid */
export const ArrearsPreview = named(
  "ArrearsPreview",
  z.object({
    fromMonth: z.string(),
    toMonth: z.string(),
    /* "Sep 2026–Nov 2026" */
    label: z.string(),
    months: z.array(ArrearsMonth),
    earning: wire.money(),
    deduction: wire.money(),
    amount: wire.money()
  })
);

/* A salary revision. Bank account and PAN are masked (XXXXXXXX9012) */
export const SalaryRevision = named(
  "SalaryRevision",
  tableRow(employeeSalaries).extend({
    lines: z.array(
      tableRow(employeeSalaryLines).extend({
        component: SalaryComponent.pick({ id: true, code: true, name: true, kind: true, calculation: true })
      })
    ),
    user: HrPerson,
    /* Arrears it owes for finalized months: amount once a run includes them, paidAt once that
       run is finalized */
    arrears: z
      .object({
        id: wire.id(),
        fromMonth: z.string(),
        toMonth: z.string(),
        amount: wire.money().nullable(),
        paidAt: wire.dateTime().nullable(),
        run: RunRef.nullable()
      })
      .nullable(),
    /* The revision in force today: the employee's current salary */
    isCurrent: z.boolean()
  })
);

/* POST /hr/employee-salaries: the saved revision (201) with the arrears it owes as they stand
   today, or with dryRun the checks' outcome and the arrears it would pay (200, nothing saved) */
export const SalaryRevisionSaved = named(
  "SalaryRevisionSaved",
  SalaryRevision.extend({ arrearsDue: ArrearsPreview.nullable() })
);
export const SalaryPreview = named(
  "SalaryPreview",
  z.object({
    dryRun: z.literal(true),
    userId: wire.id(),
    effectiveFrom: wire.date(),
    monthlyBasic: wire.money(),
    arrears: ArrearsPreview.nullable()
  })
);

/* A run on its own: its month's label and the working days its payslips have no attendance
   mark for (summed over payslips; employees with any). Unmarked days are paid. */
export const PayrollRun = named("PayrollRun", tableRow(payrollRuns));
export const PayrollRunDetail = named(
  "PayrollRunDetail",
  PayrollRun.extend({
    /* "September 2026" */
    monthLabel: z.string(),
    unmarked: z.object({ workingDays: z.number().int(), days: z.number().int(), employees: z.number().int() })
  })
);
/* After a run or a recalculation: the active employees left out (no salary in force) */
export const PayrollRunComputed = named(
  "PayrollRunComputed",
  PayrollRunDetail.extend({ withoutSalary: z.array(z.object({ userId: wire.id(), name: z.string() })) })
);

/* An earning or deduction line of a payslip */
export const PayLine = named(
  "PayLine",
  z.object({
    /* null on Basic and arrears lines */
    componentId: wire.id().nullable(),
    code: z.string(),
    name: z.string(),
    kind: z.enum(SALARY_COMPONENT_KINDS),
    calculation: z.enum(SALARY_CALCULATIONS),
    /* An amount (FIXED) or a percent of basic */
    value: z.number(),
    amount: wire.money(),
    /* On an "Arrears …" line (code ARREARS): the revision and the months it pays for */
    arrears: z
      .object({ salaryId: wire.id(), fromMonth: z.string(), toMonth: z.string(), months: z.array(ArrearsMonth) })
      .optional()
  })
);

const payslipFields = {
  /* Days by attendance status in the month */
  attendance: StaffAttendanceCounts,
  earnings: z.array(PayLine),
  deductions: z.array(PayLine)
};

export const Payslip = named("Payslip", tableRow(payslips).extend(payslipFields));

/* One payslip, and the employee's own list: with its run */
export const PayslipWithRun = named(
  "PayslipWithRun",
  Payslip.extend({ run: RunRef.extend({ finalizedAt: wire.dateTime().nullable() }) })
);

export const payrollResponses = {
  component: SalaryComponent,
  componentUsage: SalaryComponentUsage,
  componentsUsage: z.array(SalaryComponentUsage),
  salaryCreated: z.union([SalaryRevisionSaved, SalaryPreview]),
  salary: SalaryRevision,
  salaries: z.array(SalaryRevision),
  run: PayrollRunDetail,
  runComputed: PayrollRunComputed,
  runs: z.array(PayrollRun),
  payslips: z.array(Payslip),
  payslip: PayslipWithRun,
  myPayslips: z.array(PayslipWithRun),
  removed: z.null()
};
