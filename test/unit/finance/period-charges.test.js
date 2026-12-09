/* Transport and hostel charges by month (finance/shared/utils/periodCharges.util.js): which
   dates each installment of a plan covers, and what a student's stop/room segments cost over
   them under the part-month rules FULL_MONTH, HALF_MONTH, DAILY and NO_CHARGE (joining or
   leaving mid-month, same-day stays, February in common and leap years, fee changes within
   a month, periods that start mid-month). Amounts are in paise.

     node --test test/unit/finance/period-charges.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { annualFees, installmentLines } from "../../../src/modules/finance/shared/utils/invoiceMath.util.js";
import { installmentPeriod, periodCharge } from "../../../src/modules/finance/shared/utils/periodCharges.util.js";

const YEAR = { start: "2026-04-01", end: "2027-03-31" };
const due = (...dates) => dates.map(dueDate => ({ dueDate }));
const QUARTERLY = due("2026-04-10", "2026-07-10", "2026-10-10", "2027-01-10");
const periods = installments => installments.map((_, i) => installmentPeriod(installments, i, YEAR.start, YEAR.end));

const seg = (from, to, monthlyFee) => ({ from, to, monthlyFee });
const Q1 = { from: "2026-04-01", to: "2026-06-30" };
const RULES = ["FULL_MONTH", "HALF_MONTH", "DAILY", "NO_CHARGE"];
const byRule = (segments, period) => Object.fromEntries(RULES.map(r => [r, periodCharge(segments, period, r).minor]));

describe("installmentPeriod", () => {
  it("splits an April–March year into quarters from each due date's month", () => {
    assert.deepEqual(periods(QUARTERLY), [
      { from: "2026-04-01", to: "2026-06-30" },
      { from: "2026-07-01", to: "2026-09-30" },
      { from: "2026-10-01", to: "2026-12-31" },
      { from: "2027-01-01", to: "2027-03-31" }
    ]);
  });

  it("starts the first installment at the year's start whatever its due date", () => {
    const [first] = periods(due("2026-03-15", "2026-10-05"));
    assert.deepEqual(first, { from: "2026-04-01", to: "2026-09-30" });
    assert.deepEqual(periods(due("2026-06-20", "2026-12-01"))[0], { from: "2026-04-01", to: "2026-11-30" });
  });

  it("covers the whole year with a single installment", () => {
    assert.deepEqual(periods(due("2026-04-15")), [{ from: "2026-04-01", to: "2027-03-31" }]);
  });

  it("ends a February installment on the 28th, or the 29th in a leap year", () => {
    const monthly = due("2027-01-05", "2027-02-05", "2027-03-05");
    assert.equal(installmentPeriod(monthly, 1, YEAR.start, YEAR.end).to, "2027-02-28");
    const leap = due("2028-01-05", "2028-02-05", "2028-03-05");
    assert.deepEqual(installmentPeriod(leap, 1, "2027-04-01", "2028-03-31"), { from: "2028-02-01", to: "2028-02-29" });
  });

  it("leaves the first of two installments due in one month covering nothing", () => {
    const [, first, second] = periods(due("2026-04-10", "2026-07-05", "2026-07-25", "2026-10-10"));
    assert.deepEqual(first, { from: "2026-07-01", to: "2026-06-30" });
    assert.deepEqual(second, { from: "2026-07-01", to: "2026-09-30" });
    assert.deepEqual(periodCharge([seg("2026-04-01", null, 1000)], first, "FULL_MONTH"), { minor: 0, months: [] });
  });

  it("clamps a due date after the year's end to the last day", () => {
    const list = periods(due("2026-04-10", "2027-04-15"));
    assert.deepEqual(list, [
      { from: "2026-04-01", to: "2027-03-30" },
      { from: "2027-03-31", to: "2027-03-31" }
    ]);
  });

  it("leaves no day uncovered or covered twice", () => {
    const monthly = due(
      ...Array.from(
        { length: 12 },
        (_, i) => `${i < 9 ? 2026 : 2027}-${String(((i + 3) % 12) + 1).padStart(2, "0")}-10`
      )
    );
    const list = periods(monthly);
    assert.equal(list[0].from, YEAR.start);
    assert.equal(list.at(-1).to, YEAR.end);
    for (let i = 1; i < list.length; i++) {
      const dayAfter = new Date(`${list[i - 1].to}T00:00:00Z`);
      dayAfter.setUTCDate(dayAfter.getUTCDate() + 1);
      assert.equal(list[i].from, dayAfter.toISOString().slice(0, 10));
    }
  });
});

describe("periodCharge: whole months", () => {
  it("charges each full month at the monthly fee and lists the months", () => {
    assert.deepEqual(periodCharge([seg("2026-01-01", null, 1200)], Q1, "DAILY"), {
      minor: 360000,
      months: [
        { month: "2026-04", days: 30, of: 30, minor: 120000 },
        { month: "2026-05", days: 31, of: 31, minor: 120000 },
        { month: "2026-06", days: 30, of: 30, minor: 120000 }
      ]
    });
  });

  it("is the same under every rule when no month is partial", () => {
    assert.deepEqual(byRule([seg("2026-04-01", "2026-06-30", 950)], Q1), {
      FULL_MONTH: 285000,
      HALF_MONTH: 285000,
      DAILY: 285000,
      NO_CHARGE: 285000
    });
  });

  it("charges nothing for segments outside the period", () => {
    assert.deepEqual(periodCharge([seg("2026-07-01", null, 1000), seg("2026-01-01", "2026-03-31", 1000)], Q1), {
      minor: 0,
      months: []
    });
  });

  it("charges nothing for an empty period", () => {
    assert.deepEqual(periodCharge([seg("2026-04-01", null, 1000)], { from: "2026-05-01", to: "2026-04-30" }), {
      minor: 0,
      months: []
    });
  });

  it("defaults to FULL_MONTH when no rule is given", () => {
    const joinedLate = [seg("2026-06-25", null, 1000)];
    assert.equal(periodCharge(joinedLate, Q1).minor, 100000);
    assert.equal(periodCharge(joinedLate, Q1, null).minor, 100000);
  });

  it("reads numeric-string fees with paise", () => {
    assert.equal(periodCharge([seg("2026-04-01", null, "1250.50")], Q1).minor, 375150);
  });
});

describe("periodCharge: part months", () => {
  it("joining on the 10th (21 of 30 days): full, full, 21/30, free", () => {
    const result = byRule([seg("2026-04-10", null, 1200)], Q1);
    assert.deepEqual(result, {
      FULL_MONTH: 360000,
      HALF_MONTH: 360000,
      DAILY: 84000 + 240000,
      NO_CHARGE: 240000
    });
  });

  it("keeps a free part month in the list with 0 paise", () => {
    const { months } = periodCharge([seg("2026-04-10", null, 1200)], Q1, "NO_CHARGE");
    assert.deepEqual(months[0], { month: "2026-04", days: 21, of: 30, minor: 0 });
  });

  it("HALF_MONTH charges half for 15 days or fewer and in full from 16", () => {
    const april = { from: "2026-04-01", to: "2026-04-30" };
    const half = from => periodCharge([seg(from, null, 1000)], april, "HALF_MONTH").minor;
    assert.equal(half("2026-04-15"), 100000); // 16 days
    assert.equal(half("2026-04-16"), 50000); // 15 days
    assert.equal(half("2026-04-30"), 50000); // 1 day
  });

  it("leaving on the 5th of June charges 5/30 days under DAILY", () => {
    const { minor, months } = periodCharge([seg("2026-04-01", "2026-06-05", 1200)], Q1, "DAILY");
    assert.deepEqual(months.at(-1), { month: "2026-06", days: 5, of: 30, minor: 20000 });
    assert.equal(minor, 260000);
  });

  it("a same-day start and end counts as one day", () => {
    const stay = [seg("2026-05-20", "2026-05-20", 1200)];
    assert.deepEqual(byRule(stay, Q1), { FULL_MONTH: 120000, HALF_MONTH: 60000, DAILY: 3871, NO_CHARGE: 0 });
    assert.deepEqual(periodCharge(stay, Q1, "DAILY").months, [{ month: "2026-05", days: 1, of: 31, minor: 3871 }]);
  });

  it("rounds a DAILY charge to the nearest paisa", () => {
    const april = { from: "2026-04-01", to: "2026-04-30" };
    assert.equal(periodCharge([seg("2026-04-21", null, 1000)], april, "DAILY").minor, 33333); // 10/30 of 1,00,000
    assert.equal(periodCharge([seg("2026-04-11", null, 1000)], april, "DAILY").minor, 66667); // 20/30
  });

  it("joining on 15 February: 14 of 28 days in a common year", () => {
    const feb = { from: "2027-02-01", to: "2027-02-28" };
    assert.deepEqual(byRule([seg("2027-02-15", null, 1000)], feb), {
      FULL_MONTH: 100000,
      HALF_MONTH: 50000,
      DAILY: 50000,
      NO_CHARGE: 0
    });
  });

  it("joining on 15 February: 15 of 29 days in a leap year", () => {
    const feb = { from: "2028-02-01", to: "2028-02-29" };
    const result = periodCharge([seg("2028-02-15", null, 1000)], feb, "DAILY");
    assert.deepEqual(result.months, [{ month: "2028-02", days: 15, of: 29, minor: 51724 }]);
    assert.equal(periodCharge([seg("2028-02-15", null, 1000)], feb, "HALF_MONTH").minor, 50000);
    assert.equal(periodCharge([seg("2028-02-14", null, 1000)], feb, "HALF_MONTH").minor, 100000); // 16 days
  });

  it("a break within a month charges the days used (left on the 10th, back on the 21st)", () => {
    const april = { from: "2026-04-01", to: "2026-04-30" };
    const away = [seg("2026-04-01", "2026-04-10", 1000), seg("2026-04-21", null, 1000)];
    assert.deepEqual(byRule(away, april), { FULL_MONTH: 100000, HALF_MONTH: 100000, DAILY: 66667, NO_CHARGE: 0 });
  });

  it("a stay crossing the year end bills only the days inside the period", () => {
    const q3 = { from: "2026-10-01", to: "2026-12-31" };
    const { months } = periodCharge([seg("2026-12-20", "2027-01-10", 3100)], q3, "DAILY");
    assert.deepEqual(months, [{ month: "2026-12", days: 12, of: 31, minor: 120000 }]);
  });
});

describe("periodCharge: fee changes and periods starting mid-month", () => {
  it("weights the fee by days when the stop changes within a fully used month", () => {
    const april = { from: "2026-04-01", to: "2026-04-30" };
    const moved = [seg("2026-04-01", "2026-04-15", 1000), seg("2026-04-16", null, 1500)];
    assert.equal(periodCharge(moved, april, "NO_CHARGE").minor, 125000);
  });

  it("applies the rule to the day-weighted fee in a part month", () => {
    const april = { from: "2026-04-01", to: "2026-04-30" };
    const twoStops = [seg("2026-04-01", "2026-04-05", 900), seg("2026-04-26", null, 1500)];
    assert.equal(periodCharge(twoStops, april, "DAILY").minor, 40000); // avg 1,200 x 10/30
    assert.equal(periodCharge(twoStops, april, "HALF_MONTH").minor, 60000);
  });

  it("caps the days used at the month's length when segments overlap", () => {
    const april = { from: "2026-04-01", to: "2026-04-30" };
    const { months } = periodCharge([seg("2026-04-01", null, 1000), seg("2026-04-01", "2026-04-30", 2000)], april);
    assert.deepEqual(months, [{ month: "2026-04", days: 30, of: 30, minor: 150000 }]);
  });

  it("charges a full month to a student on every day of a period that starts mid-month", () => {
    const fromThe15th = { from: "2026-04-15", to: "2026-05-31" };
    const { months } = periodCharge([seg("2026-04-01", null, 1000)], fromThe15th, "DAILY");
    assert.deepEqual(months[0], { month: "2026-04", days: 16, of: 16, minor: 100000 });
  });

  it("prorates a mid-month period's first month by the days of the period", () => {
    const fromThe15th = { from: "2026-04-15", to: "2026-04-30" };
    assert.equal(periodCharge([seg("2026-04-19", null, 1600)], fromThe15th, "DAILY").minor, 120000); // 12/16
  });

  /* PRORATA_RULES is validated where the setting is saved; an unknown rule would make a part
     month NaN. Documented as current behaviour. */
  it("gives NaN for a part month under an unknown rule (current behaviour)", () => {
    const april = { from: "2026-04-01", to: "2026-04-30" };
    assert.ok(Number.isNaN(periodCharge([seg("2026-04-20", null, 1000)], april, "WEEKLY").minor));
    assert.equal(periodCharge([seg("2026-04-01", null, 1000)], april, "WEEKLY").minor, 100000);
  });
});

describe("a year of transport billing", () => {
  /* Joins on 17 August, moves to a dearer stop on 1 November, leaves on 10 February */
  const segments = [seg("2026-08-17", "2026-10-31", 1500), seg("2026-11-01", "2027-02-10", 1800)];

  it("bills each month exactly once across a plan's installments, under every rule", () => {
    for (const rule of RULES) {
      const perInstallment = periods(QUARTERLY).map(period => periodCharge(segments, period, rule).minor);
      assert.equal(
        perInstallment.reduce((a, b) => a + b, 0),
        periodCharge(segments, { from: YEAR.start, to: YEAR.end }, rule).minor,
        rule
      );
    }
  });

  it("bills the quarters by the HALF_MONTH rule", () => {
    const bills = periods(QUARTERLY).map(period => periodCharge(segments, period, "HALF_MONTH").minor);
    // Q1 nothing; Q2 half of August (15 days) + September; Q3 Oct-Dec; Q4 January + half of February (10 days)
    assert.deepEqual(bills, [0, 75000 + 150000, 150000 + 180000 + 180000, 180000 + 90000]);
  });

  it("takes a percentage concession off the period's charge as one line", () => {
    const { minor } = periodCharge(segments, periods(QUARTERLY)[1], "DAILY");
    assert.equal(minor, 72581 + 150000); // August 15/31 of 1,500 rounds to 725.81
    const staffWard = { id: "c1", name: "Staff ward", concessionType: "PERCENT", value: 50 };
    const [line] = installmentLines(
      annualFees([{ feeHeadId: "transport", amount: minor / 100 }], [staffWard]),
      [100],
      0
    );
    assert.deepEqual(line, {
      feeHeadId: "transport",
      amount: 2225.81,
      discount: 1112.91,
      netAmount: 1112.9,
      concessions: [{ concession: staffWard, amount: 1112.91 }]
    });
  });
});

describe("periodCharge: overlapping segments never bill a month twice", () => {
  const april = { from: "2026-04-01", to: "2026-04-30" };

  it("two seats covering the same days charge one month's fee, under every rule", () => {
    const twice = [seg("2026-04-01", null, 1000), seg("2026-04-01", null, 1000)];
    assert.deepEqual(byRule(twice, april), {
      FULL_MONTH: 100000,
      HALF_MONTH: 100000,
      DAILY: 100000,
      NO_CHARGE: 100000
    });
  });

  it("a one-day seat on the first day of its replacement adds nothing beyond the dearer fee", () => {
    /* B19: the old seat ended on the day the new one began */
    const sameDay = [seg("2026-04-01", "2026-04-01", 1500), seg("2026-04-01", null, 1000)];
    for (const rule of RULES) assert.ok(periodCharge(sameDay, april, rule).minor <= 150000, rule);
  });

  it("charges at most the dearest monthly fee for any month, however many segments overlap", () => {
    const fees = [700, 1000, 1500, 2200];
    const starts = ["2026-04-01", "2026-04-05", "2026-04-12", "2026-04-20", "2026-04-30"];
    const ends = [null, "2026-04-10", "2026-04-25", "2026-04-30", "2026-05-15"];
    let combos = 0;
    for (const a of starts)
      for (const b of starts)
        for (const end of ends) {
          const segments = fees.map((fee, i) => seg(i % 2 ? a : b, i === 3 ? end : null, fee));
          for (const rule of RULES) {
            for (const month of periodCharge(segments, Q1, rule).months) {
              assert.ok(month.minor <= 220000, `${rule} ${month.month}: ${month.minor}`);
              combos++;
            }
          }
        }
    assert.ok(combos > 100);
  });
});
