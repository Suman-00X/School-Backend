/* Late fees (lateFeeFor in finance/shared/utils/invoiceMath.util.js): the delay counted from
   the end of the grace period, FIXED and PER_DAY slabs (a FIXED slab replaces what came
   before, a PER_DAY slab adds to it), closed last slabs, the rule's maximum, month and leap
   year boundaries, and paise amounts.

     node --test test/unit/finance/late-fee.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lateFeeFor } from "../../../src/modules/finance/shared/utils/invoiceMath.util.js";

const slab = (fromDay, toDay, chargeType, amount) => ({ fromDay, toDay, chargeType, amount });
const rule = (slabs, { graceDays = 0, maxAmount = null } = {}) => ({ graceDays, maxAmount, slabs });
const DUE = "2026-04-10";
/* The date `days` after the due date in April–May 2026 */
const after = days => {
  const date = new Date(`${DUE}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/* ₹5 a day for the first 10 days, ₹10 a day to day 30, then a flat ₹500 */
const TIERED = rule([slab(1, 10, "PER_DAY", 5), slab(11, 30, "PER_DAY", 10), slab(31, null, "FIXED", 500)]);

describe("lateFeeFor: no fee", () => {
  it("charges nothing without a rule or slabs", () => {
    assert.equal(lateFeeFor(null, DUE, after(30)), 0);
    assert.equal(lateFeeFor(undefined, DUE, after(30)), 0);
    assert.equal(lateFeeFor({ graceDays: 0, maxAmount: null }, DUE, after(30)), 0);
    assert.equal(lateFeeFor(rule([]), DUE, after(30)), 0);
  });

  it("charges nothing on or before the due date", () => {
    assert.equal(lateFeeFor(TIERED, DUE, DUE), 0);
    assert.equal(lateFeeFor(TIERED, DUE, "2026-04-01"), 0);
  });

  it("charges nothing within the grace period and starts the day after it", () => {
    const graced = rule([slab(1, null, "PER_DAY", 20)], { graceDays: 5 });
    assert.equal(lateFeeFor(graced, DUE, after(5)), 0);
    assert.equal(lateFeeFor(graced, DUE, after(6)), 20);
    assert.equal(lateFeeFor(graced, DUE, after(15)), 200);
  });

  it("treats a missing graceDays as no grace", () => {
    assert.equal(lateFeeFor({ slabs: [slab(1, null, "FIXED", 100)] }, DUE, after(1)), 100);
  });
});

describe("lateFeeFor: slabs", () => {
  it("charges a flat FIXED fee from the first day late, however late", () => {
    const flat = rule([slab(1, null, "FIXED", 250)]);
    assert.equal(lateFeeFor(flat, DUE, after(1)), 250);
    assert.equal(lateFeeFor(flat, DUE, after(365)), 250);
  });

  it("adds a PER_DAY amount for each day late", () => {
    const daily = rule([slab(1, null, "PER_DAY", 10)]);
    assert.equal(lateFeeFor(daily, DUE, after(1)), 10);
    assert.equal(lateFeeFor(daily, DUE, after(7)), 70);
  });

  it("accumulates PER_DAY slabs and lets a FIXED slab replace them", () => {
    const expected = { 1: 5, 10: 50, 11: 60, 20: 150, 30: 250, 31: 500, 90: 500 };
    for (const [days, fee] of Object.entries(expected)) assert.equal(lateFeeFor(TIERED, DUE, after(+days)), fee, days);
  });

  it("adds PER_DAY days to a FIXED fee owed when the slab began", () => {
    const fixedThenDaily = rule([slab(1, 15, "FIXED", 100), slab(16, null, "PER_DAY", 20)]);
    assert.equal(lateFeeFor(fixedThenDaily, DUE, after(15)), 100);
    assert.equal(lateFeeFor(fixedThenDaily, DUE, after(16)), 120);
    assert.equal(lateFeeFor(fixedThenDaily, DUE, after(20)), 200);
  });

  it("stops growing after a closed last slab", () => {
    const capped = rule([slab(1, 10, "PER_DAY", 10)]);
    assert.equal(lateFeeFor(capped, DUE, after(10)), 100);
    assert.equal(lateFeeFor(capped, DUE, after(45)), 100);
  });

  it("sorts slabs by their first day whatever order they come in", () => {
    const shuffled = rule([...TIERED.slabs].reverse());
    assert.equal(lateFeeFor(shuffled, DUE, after(20)), 150);
    assert.deepEqual(
      shuffled.slabs.map(s => s.fromDay),
      [31, 11, 1],
      "the rule's own slabs are not reordered"
    );
  });

  /* Gaps are refused when a rule is saved (lateFeeRule.service checkSlabs) */
  it("charges nothing for days in a gap between slabs (current behaviour)", () => {
    const gappy = rule([slab(1, 5, "PER_DAY", 10), slab(11, null, "PER_DAY", 20)]);
    assert.equal(lateFeeFor(gappy, DUE, after(8)), 50);
    assert.equal(lateFeeFor(gappy, DUE, after(12)), 90);
  });

  it("counts the grace period before the slabs: slab day 1 is the first day after grace", () => {
    const graced = rule(TIERED.slabs, { graceDays: 7 });
    assert.equal(lateFeeFor(graced, DUE, after(17)), 50);
    assert.equal(lateFeeFor(graced, DUE, after(38)), 500);
  });
});

describe("lateFeeFor: maximum", () => {
  const daily = slabs => rule(slabs, { maxAmount: 1000 });

  it("caps the fee at the rule's maximum", () => {
    const capped = daily([slab(1, null, "PER_DAY", 50)]);
    assert.equal(lateFeeFor(capped, DUE, after(10)), 500);
    assert.equal(lateFeeFor(capped, DUE, after(20)), 1000);
    assert.equal(lateFeeFor(capped, DUE, after(60)), 1000);
  });

  it("caps a FIXED slab too", () => {
    assert.equal(lateFeeFor(daily([slab(1, null, "FIXED", 1500)]), DUE, after(3)), 1000);
  });

  it("reads a maximum given as a numeric string", () => {
    assert.equal(lateFeeFor(rule([slab(1, null, "PER_DAY", 100)], { maxAmount: "750.00" }), DUE, after(30)), 750);
  });

  it("charges nothing under a maximum of 0, and no cap without one", () => {
    assert.equal(lateFeeFor(rule([slab(1, null, "FIXED", 100)], { maxAmount: 0 }), DUE, after(5)), 0);
    const uncapped = { graceDays: 0, slabs: [slab(1, null, "PER_DAY", 100)] };
    assert.equal(lateFeeFor(uncapped, DUE, after(400)), 40000);
  });
});

describe("lateFeeFor: calendar and paise", () => {
  const daily = rule([slab(1, null, "PER_DAY", 10)]);

  it("counts across the end of February in common and leap years", () => {
    assert.equal(lateFeeFor(daily, "2027-02-25", "2027-03-05"), 80); // 8 days
    assert.equal(lateFeeFor(daily, "2028-02-25", "2028-03-05"), 90); // 9 days, 29 February
  });

  it("counts across the calendar year end", () => {
    assert.equal(lateFeeFor(daily, "2026-12-31", "2027-01-01"), 10);
    assert.equal(lateFeeFor(daily, "2026-12-15", "2027-01-14"), 300);
  });

  it("multiplies paise amounts exactly", () => {
    assert.equal(lateFeeFor(rule([slab(1, null, "PER_DAY", 0.1)]), DUE, after(3)), 0.3);
    assert.equal(lateFeeFor(rule([slab(1, null, "PER_DAY", "2.50")]), DUE, after(3)), 7.5);
    assert.equal(lateFeeFor(rule([slab(1, null, "PER_DAY", 33.33)]), DUE, after(3)), 99.99);
  });
});
