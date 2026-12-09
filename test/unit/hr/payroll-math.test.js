/* Payroll arithmetic (hr/shared/utils/payrollMath.util.js): salary lines as a fixed amount or
   a percent of basic, approved leave per day (half days, paid vs unpaid, overlapping
   requests), loss-of-pay per attendance mark, and whole payslips (LOP over the month's own
   number of days, rounded to the paisa, net pay never negative).

     node --test test/unit/hr/payroll-math.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  arrearsLines,
  computeArrears,
  computePayslip,
  leaveCoverage,
  lineAmount,
  lopForDay
} from "../../../src/modules/hr/shared/utils/payrollMath.util.js";

const leave = (fromDate, toDate, { halfDay = false, isPaid = true } = {}) => ({
  request: { fromDate, toDate, halfDay },
  leaveType: { isPaid }
});

const component = (code, kind, calculation = "FIXED") => ({ code, name: code, kind, calculation });

/* Basic 30,000 + HRA 40% of basic + conveyance 1,600; PF 12% of basic and professional tax 200 */
const salary = {
  monthlyBasic: 30000,
  lines: [
    { componentId: "pf", value: 12, component: component("PF", "DEDUCTION", "PERCENT_OF_BASIC") },
    { componentId: "hra", value: 40, component: component("HRA", "EARNING", "PERCENT_OF_BASIC") },
    { componentId: "conv", value: 1600, component: component("CONV", "EARNING") },
    { componentId: "pt", value: 200, component: component("PT", "DEDUCTION") }
  ]
};
const september = { start: "2026-09-01", end: "2026-09-30", days: 30 };
const february = { start: "2027-02-01", end: "2027-02-28", days: 28 };
const present = (dates, status = "PRESENT") => dates.map(date => ({ date, status }));

describe("payroll: salary lines", () => {
  it("takes a fixed amount as it is and a percent of basic to the paisa", () => {
    assert.equal(lineAmount(30000, "FIXED", 1600), 1600);
    assert.equal(lineAmount(30000, "PERCENT_OF_BASIC", 40), 12000);
    assert.equal(lineAmount(23456.78, "PERCENT_OF_BASIC", 12), 2814.81);
    assert.equal(lineAmount(1999.99, "PERCENT_OF_BASIC", 12.5), 250);
  });
});

describe("payroll: approved leave per day", () => {
  it("covers each day of a request inside the month only", () => {
    const cover = leaveCoverage([leave("2026-08-30", "2026-09-02")], "2026-09-01", "2026-09-30");
    assert.deepEqual([...cover.keys()], ["2026-09-01", "2026-09-02"]);
    assert.deepEqual(cover.get("2026-09-01"), { paid: 1, unpaid: 0 });
  });

  it("counts a half-day request as half, and two half days on one date as one day at most", () => {
    const cover = leaveCoverage(
      [leave("2026-09-10", "2026-09-10", { halfDay: true }), leave("2026-09-10", "2026-09-10", { halfDay: true })],
      september.start,
      september.end
    );
    assert.deepEqual(cover.get("2026-09-10"), { paid: 1, unpaid: 0 });
    const capped = leaveCoverage(
      [leave("2026-09-11", "2026-09-11"), leave("2026-09-11", "2026-09-11")],
      september.start,
      september.end
    );
    assert.deepEqual(capped.get("2026-09-11"), { paid: 1, unpaid: 0 }, "never more than a whole day");
  });

  it("keeps paid and unpaid leave apart", () => {
    const cover = leaveCoverage(
      [
        leave("2026-09-15", "2026-09-15", { halfDay: true }),
        leave("2026-09-15", "2026-09-15", { halfDay: true, isPaid: false })
      ],
      september.start,
      september.end
    );
    assert.deepEqual(cover.get("2026-09-15"), { paid: 0.5, unpaid: 0.5 });
  });

  it("covers nothing for a request outside the month", () => {
    assert.equal(leaveCoverage([leave("2026-10-01", "2026-10-03")], september.start, september.end).size, 0);
  });
});

describe("payroll: loss of pay per marked day", () => {
  it("charges nothing for present or on-duty days", () => {
    assert.equal(lopForDay("PRESENT"), 0);
    assert.equal(lopForDay("ON_DUTY"), 0);
    assert.equal(lopForDay("PRESENT", { paid: 0, unpaid: 1 }), 0);
  });

  it("charges an absence in full unless paid leave covers it", () => {
    assert.equal(lopForDay("ABSENT"), 1);
    assert.equal(lopForDay("ABSENT", { paid: 0.5, unpaid: 0 }), 0.5);
    assert.equal(lopForDay("ABSENT", { paid: 1, unpaid: 0 }), 0);
  });

  it("charges the unworked half of a half day, less paid leave", () => {
    assert.equal(lopForDay("HALF_DAY"), 0.5);
    assert.equal(lopForDay("HALF_DAY", { paid: 0.5, unpaid: 0 }), 0);
    assert.equal(lopForDay("HALF_DAY", { paid: 1, unpaid: 0 }), 0, "never below zero");
  });

  it("charges a LEAVE mark only for the unpaid leave approved on that day", () => {
    assert.equal(lopForDay("LEAVE"), 0, "a LEAVE mark without approved unpaid leave costs nothing");
    assert.equal(lopForDay("LEAVE", { paid: 0, unpaid: 1 }), 1);
    assert.equal(lopForDay("LEAVE", { paid: 0.5, unpaid: 0.5 }), 0.5);
    assert.equal(lopForDay("LEAVE", { paid: 1, unpaid: 0 }), 0);
  });
});

describe("payroll: payslips", () => {
  it("adds basic first, sorts lines by code and works out net pay for a full month", () => {
    const slip = computePayslip({ salary, month: september, marks: [], leaves: [] });
    assert.deepEqual(
      slip.earnings.map(line => [line.code, line.amount]),
      [
        ["BASIC", 30000],
        ["CONV", 1600],
        ["HRA", 12000]
      ]
    );
    assert.deepEqual(
      slip.deductions.map(line => [line.code, line.amount]),
      [
        ["PF", 3600],
        ["PT", 200]
      ]
    );
    assert.equal(slip.totalEarnings, 43600);
    assert.equal(slip.totalDeductions, 3800);
    assert.equal(slip.lopDays, 0);
    assert.equal(slip.paidDays, 30);
    assert.equal(slip.grossPay, 43600);
    assert.equal(slip.netPay, 39800);
  });

  it("charges loss of pay as earnings / days in the month x LOP days, to the paisa", () => {
    /* 2 absences, one half day: 2.5 LOP days of 30 -> 43600 x 2.5 / 30 = 3633.33 */
    const marks = [
      ...present(["2026-09-01", "2026-09-02"]),
      ...present(["2026-09-03", "2026-09-04"], "ABSENT"),
      ...present(["2026-09-05"], "HALF_DAY")
    ];
    const slip = computePayslip({ salary, month: september, marks, leaves: [] });
    assert.equal(slip.lopDays, 2.5);
    assert.equal(slip.paidDays, 27.5);
    assert.equal(slip.lopAmount, 3633.33);
    assert.equal(slip.grossPay, 39966.67);
    assert.equal(slip.netPay, 36166.67);
    assert.deepEqual(slip.attendance, { PRESENT: 2, ABSENT: 2, HALF_DAY: 1, LEAVE: 0, ON_DUTY: 0 });
  });

  it("uses the month's own length: one LOP day costs more in February", () => {
    const one = month =>
      computePayslip({ salary, month, marks: present([month.start], "ABSENT"), leaves: [] }).lopAmount;
    assert.equal(one(september), 1453.33);
    assert.equal(one(february), 1557.14);
  });

  it("does not charge absences covered by approved paid leave, and charges approved unpaid leave", () => {
    const marks = [
      ...present(["2026-09-07"], "ABSENT"),
      ...present(["2026-09-08"], "LEAVE"),
      ...present(["2026-09-09"], "LEAVE")
    ];
    const leaves = [leave("2026-09-07", "2026-09-08"), leave("2026-09-09", "2026-09-09", { isPaid: false })];
    const slip = computePayslip({ salary, month: september, marks, leaves });
    assert.equal(slip.lopDays, 1);
    assert.equal(slip.lopAmount, 1453.33);
  });

  it("never charges more LOP days than the month has, nor a negative net pay", () => {
    const allAbsent = Array.from({ length: 31 }, (_, i) => ({
      date: `2026-09-${String(Math.min(i + 1, 30)).padStart(2, "0")}`,
      status: "ABSENT"
    }));
    const slip = computePayslip({ salary, month: september, marks: allAbsent, leaves: [] });
    assert.equal(slip.lopDays, 30);
    assert.equal(slip.paidDays, 0);
    assert.equal(slip.grossPay, 0);
    assert.equal(slip.netPay, 0, "deductions beyond gross pay are not carried as a debt");
    assert.equal(slip.totalDeductions, 3800);
  });

  it("handles a salary with no lines (basic only)", () => {
    const slip = computePayslip({
      salary: { monthlyBasic: 18000.5, lines: [] },
      month: february,
      marks: present(["2027-02-01"], "HALF_DAY"),
      leaves: []
    });
    /* 18000.50 x 0.5 / 28 = 321.4375 -> 321.44 */
    assert.equal(slip.lopAmount, 321.44);
    assert.equal(slip.netPay, 17679.06);
  });
});

describe("payroll: arrears for finalized months (B13)", () => {
  /* September as issued under basic 30,000 with 3 LOP days of 30: earnings 43,600, LOP 4,360,
     gross 39,240, deductions 3,800; and October (no LOP) carrying 1,000 of earlier arrears */
  const issued = [
    {
      month: "2026-10",
      payslipNumber: "PSL-202610-0001",
      daysInMonth: 31,
      lopDays: 0,
      grossPay: 44600,
      totalDeductions: 3900,
      earnings: [
        { code: "BASIC", amount: 30000 },
        { code: "ARREARS", amount: 1000 }
      ],
      deductions: [
        { code: "PF", amount: 3600 },
        { code: "ARREARS", amount: 100 }
      ]
    },
    {
      month: "2026-09",
      payslipNumber: "PSL-202609-0001",
      daysInMonth: 30,
      lopDays: 3,
      grossPay: 39240,
      totalDeductions: 3800,
      earnings: [],
      deductions: []
    }
  ];
  const raised = { ...salary, monthlyBasic: 36000 };

  it("pays each month's gross under the new salary, prorated by its own LOP, less what it paid", () => {
    const arrears = computeArrears(raised, issued);
    /* Under 36,000: earnings 52,000 and deductions 4,520. September: LOP 52,000 / 30 × 3 = 5,200,
       gross 46,800. October: gross 52,000 against 43,600 paid on its own (44,600 less 1,000 arrears) */
    assert.deepEqual(
      arrears.months.map(m => [m.month, m.dueGross, m.paidGross, m.dueDeductions, m.paidDeductions]),
      [
        ["2026-09", 46800, 39240, 4520, 3800],
        ["2026-10", 52000, 43600, 4520, 3800]
      ]
    );
    assert.deepEqual([arrears.earning, arrears.deduction, arrears.amount], [15960, 1440, 14520]);
  });

  it("pays a smaller deduction back with the earning and never recovers a cut", () => {
    const noDeductions = { monthlyBasic: 30000, lines: salary.lines.filter(l => l.component.kind === "EARNING") };
    const lower = computeArrears(noDeductions, [issued[1]]);
    /* Same gross (39,240), 3,800 less deducted: all of it paid as earning */
    assert.deepEqual([lower.earning, lower.deduction, lower.amount], [3800, 0, 3800]);
    const cut = computeArrears({ ...salary, monthlyBasic: 20000 }, [issued[1]]);
    assert.ok(cut.amount < 0, "nothing to pay");
  });

  it("puts arrears on top of the month's pay, outside its loss of pay", () => {
    const arrears = computeArrears(raised, [issued[1]]);
    const lines = arrearsLines({ salaryId: "s", fromMonth: "2026-09", toMonth: "2026-09", label: "Sep 2026", arrears });
    assert.deepEqual(
      [...lines.earnings, ...lines.deductions].map(l => [l.code, l.name, l.kind, l.amount]),
      [
        ["ARREARS", "Arrears Sep 2026", "EARNING", 7560],
        ["ARREARS", "Arrears Sep 2026", "DEDUCTION", 720]
      ]
    );
    /* A month with 15 LOP days: loss of pay is on the month's 43,600 only */
    const slip = computePayslip({
      salary,
      month: september,
      marks: Array.from({ length: 15 }, (_, d) => ({
        date: `2026-09-${String(d + 1).padStart(2, "0")}`,
        status: "ABSENT"
      })),
      leaves: [],
      arrears: lines
    });
    assert.deepEqual(
      [slip.lopDays, slip.totalEarnings, slip.lopAmount, slip.grossPay, slip.totalDeductions, slip.netPay],
      [15, 51160, 21800, 29360, 4520, 24840]
    );
  });
});
