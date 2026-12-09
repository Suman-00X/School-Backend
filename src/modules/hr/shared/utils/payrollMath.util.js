import { fromMinor, percentOf, sum, toMinor } from "../../../../common/money/money.js";
import { eachDay, maxDate, minDate } from "../../../../common/utils/date.util.js";
import { STAFF_ATTENDANCE_STATUSES } from "../constants/hr.constants.js";

/* Pure payroll arithmetic (exact, in minor units via common/money) */

/* A salary line's amount for the month: a fixed amount, or a percent of basic */
export const lineAmount = (monthlyBasic, calculation, value) =>
  calculation === "PERCENT_OF_BASIC" ? percentOf(monthlyBasic, value) : value;

/* How much of each day approved leave covers: date -> { paid, unpaid } (0, 0.5 or 1) */
export const leaveCoverage = (leaves, start, end) => {
  const cover = new Map();
  for (const { request, leaveType } of leaves) {
    const share = request.halfDay ? 0.5 : 1;
    const key = leaveType.isPaid ? "paid" : "unpaid";
    for (const day of eachDay(maxDate(request.fromDate, start), minDate(request.toDate, end))) {
      const entry = cover.get(day) ?? { paid: 0, unpaid: 0 };
      entry[key] = Math.min(1, entry[key] + share);
      cover.set(day, entry);
    }
  }
  return cover;
};

const ATTENDED = { PRESENT: 1, ON_DUTY: 1, HALF_DAY: 0.5, ABSENT: 0 };

/* Loss-of-pay share of one marked day:
   - ABSENT / HALF_DAY: the part not worked, less what approved paid leave covers
   - LEAVE: whatever approved unpaid leave covers (a LEAVE mark under paid leave costs nothing)
   - PRESENT / ON_DUTY: nothing */
export const lopForDay = (status, cover = { paid: 0, unpaid: 0 }) => {
  if (status === "ABSENT" || status === "HALF_DAY") return Math.max(0, 1 - ATTENDED[status] - cover.paid);
  if (status === "LEAVE") return Math.min(cover.unpaid, 1 - cover.paid);
  return 0;
};

/* A salary's lines for a month: Basic first, then its components by code */
const salaryLines = salary => {
  const basic = salary.monthlyBasic;
  const lines = [...salary.lines]
    .sort((a, b) => a.component.code.localeCompare(b.component.code))
    .map(line => ({
      componentId: line.componentId,
      code: line.component.code,
      name: line.component.name,
      kind: line.component.kind,
      calculation: line.component.calculation,
      value: line.value,
      amount: lineAmount(basic, line.component.calculation, line.value)
    }));
  const earnings = [
    {
      componentId: null,
      code: "BASIC",
      name: "Basic",
      kind: "EARNING",
      calculation: "FIXED",
      value: basic,
      amount: basic
    },
    ...lines.filter(line => line.kind === "EARNING")
  ];
  return { earnings, deductions: lines.filter(line => line.kind === "DEDUCTION") };
};

/* The money of a payslip. Loss of pay is on the month's own earnings only: arrears lines
   (extra) are added after it, in full. */
const payAmounts = ({ earnings, deductions, days, lopDays, extra = { earnings: [], deductions: [] } }) => {
  /* Loss of pay = monthly earnings / days in the month × LOP days, rounded to the paisa */
  const monthMinor = toMinor(sum(earnings.map(line => line.amount)));
  const lopMinor = Math.min(monthMinor, Math.round((monthMinor * lopDays) / days));
  const allEarnings = [...earnings, ...extra.earnings];
  const allDeductions = [...deductions, ...extra.deductions];
  const totalEarnings = sum(allEarnings.map(line => line.amount));
  const grossMinor = toMinor(totalEarnings) - lopMinor;
  const totalDeductions = sum(allDeductions.map(line => line.amount));
  return {
    earnings: allEarnings,
    deductions: allDeductions,
    totalEarnings,
    lopAmount: fromMinor(lopMinor),
    grossPay: fromMinor(grossMinor),
    totalDeductions,
    /* Never negative: deductions beyond gross pay are not carried as a debt */
    netPay: fromMinor(Math.max(0, grossMinor - toMinor(totalDeductions)))
  };
};

/* One employee's payslip figures for a month.
   salary: { monthlyBasic, lines: [{ componentId, value, component: { code, name, kind, calculation } }] }
   month:  { start, end, days }    marks: [{ date, status }]    leaves: [{ request, leaveType }]
   arrears: { earnings: [line], deductions: [line] } from arrearsLines(), paid on top */
export const computePayslip = ({ salary, month, marks, leaves, arrears }) => {
  const cover = leaveCoverage(leaves, month.start, month.end);
  const attendance = Object.fromEntries(STAFF_ATTENDANCE_STATUSES.map(status => [status, 0]));
  let lopDays = 0;
  for (const mark of marks) {
    attendance[mark.status]++;
    lopDays += lopForDay(mark.status, cover.get(mark.date));
  }
  lopDays = Math.min(lopDays, month.days);

  return {
    daysInMonth: month.days,
    lopDays,
    paidDays: month.days - lopDays,
    attendance,
    monthlyBasic: salary.monthlyBasic,
    ...payAmounts({ ...salaryLines(salary), days: month.days, lopDays, extra: arrears })
  };
};

export const ARREARS_CODE = "ARREARS";

/* What a payslip paid on its own, without arrears it carried for earlier months */
const paidOnItsOwn = (slip, key, total) =>
  fromMinor(
    toMinor(slip[total]) - toMinor(sum(slip[key].filter(line => line.code === ARREARS_CODE).map(line => line.amount)))
  );

/* Arrears a salary revision owes for finalized months (B13).
   slips: the employee's finalized payslips of those months [{ month, payslipNumber, daysInMonth,
   lopDays, grossPay, totalDeductions, earnings, deductions }].

   For each month, due = that month's payslip recomputed under the new salary with the
   payslip's own days and LOP days (same proration and rounding); paid = the payslip as issued,
   less any arrears it carried for earlier months:
     earning   = Σ (due gross pay − paid gross pay)
     deduction = Σ (due deductions − paid deductions)
   so the employee receives amount = earning − deduction = Σ (due net − paid net). When the
   new salary deducts less, that refund is paid with the earning (deduction 0). Nothing is
   recovered: amount ≤ 0 means there is nothing to pay.
   -> { months: [{ month, payslipNumber, dueGross, paidGross, dueDeductions, paidDeductions }],
        earning, deduction, amount } */
export const computeArrears = (salary, slips) => {
  const lines = salaryLines(salary);
  const months = [...slips]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map(slip => {
      const due = payAmounts({ ...lines, days: slip.daysInMonth, lopDays: slip.lopDays });
      return {
        month: slip.month,
        payslipNumber: slip.payslipNumber,
        dueGross: due.grossPay,
        paidGross: paidOnItsOwn(slip, "earnings", "grossPay"),
        dueDeductions: due.totalDeductions,
        paidDeductions: paidOnItsOwn(slip, "deductions", "totalDeductions")
      };
    });
  const difference = (due, paid) => months.reduce((total, m) => total + toMinor(m[due]) - toMinor(m[paid]), 0);
  const grossMinor = difference("dueGross", "paidGross");
  const deductionMinor = difference("dueDeductions", "paidDeductions");
  const earningMinor = deductionMinor < 0 ? grossMinor - deductionMinor : grossMinor;
  const deduction = Math.max(0, deductionMinor);
  return {
    months,
    earning: fromMinor(earningMinor),
    deduction: fromMinor(deduction),
    amount: fromMinor(earningMinor - deduction)
  };
};

/* The payslip lines of arrears ({ earnings, deductions } for computePayslip):
   "Arrears Sep 2026–Nov 2026" with the month-by-month working kept on the line */
export const arrearsLines = ({ salaryId, fromMonth, toMonth, label, arrears }) => {
  const line = (kind, amount) => ({
    componentId: null,
    code: ARREARS_CODE,
    name: `Arrears ${label}`,
    kind,
    calculation: "FIXED",
    value: amount,
    amount,
    arrears: { salaryId, fromMonth, toMonth, months: arrears.months }
  });
  return {
    earnings: [line("EARNING", arrears.earning)],
    deductions: arrears.deduction > 0 ? [line("DEDUCTION", arrears.deduction)] : []
  };
};
