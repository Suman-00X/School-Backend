/* Money arithmetic in integer paise (common/money/money.js): conversion to and from minor
   units, exact sums and differences of rupee amounts, half-up percentages, comparisons, and
   the float edge cases the conversion inherits (documented as current behaviour).

     node --test test/unit/common/money.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fromMinor, isPositive, max, percentOf, subtract, sum, toMinor } from "../../../src/common/money/money.js";

describe("toMinor", () => {
  it("converts rupees to whole paise", () => {
    assert.equal(toMinor(1), 100);
    assert.equal(toMinor(1234.56), 123456);
    assert.equal(toMinor(0.01), 1);
    assert.equal(toMinor(150000), 15000000);
  });

  it("accepts numeric strings as sent by Postgres numeric(12,2) columns", () => {
    assert.equal(toMinor("12.34"), 1234);
    assert.equal(toMinor("2500.00"), 250000);
  });

  it("treats null, undefined and the empty string as zero", () => {
    assert.equal(toMinor(null), 0);
    assert.equal(toMinor(undefined), 0);
    assert.equal(toMinor(""), 0);
  });

  it("gives NaN for text that is not a number (Indian-grouped text is not parsed)", () => {
    assert.ok(Number.isNaN(toMinor("abc")));
    assert.ok(Number.isNaN(toMinor("1,00,000")));
  });

  it("rounds a third decimal to the nearest paisa", () => {
    assert.equal(toMinor(10.126), 1013);
    assert.equal(toMinor(10.124), 1012);
    assert.equal(toMinor(0.005), 1);
  });

  it("absorbs float noise such as 0.1 + 0.2", () => {
    assert.equal(toMinor(0.1 + 0.2), 30);
  });

  /* Math.round(x * 100) on a binary double: 1.005 * 100 is 100.49999…, so these half-paisa
     values round down. Amounts are stored with 2 decimals, so this only matters for computed
     inputs; documented, not changed. */
  it("rounds some half-paisa values down because of binary floats (current behaviour)", () => {
    assert.equal(toMinor(1.005), 100);
    assert.equal(toMinor(1.255), 125);
    assert.equal(toMinor(8.675), 868);
  });

  it("rounds negative half paise towards positive infinity (Math.round)", () => {
    assert.equal(toMinor(-0.025), -2);
    assert.equal(toMinor(-12.5), -1250);
  });
});

describe("fromMinor", () => {
  it("converts paise back to rupees", () => {
    assert.equal(fromMinor(123456), 1234.56);
    assert.equal(fromMinor(1), 0.01);
    assert.equal(fromMinor(0), 0);
    assert.equal(fromMinor(-2550), -25.5);
  });

  it("rounds fractional paise first (half up)", () => {
    assert.equal(fromMinor(1234.5), 12.35);
    assert.equal(fromMinor(1234.4), 12.34);
  });

  it("round-trips every 2-decimal amount", () => {
    for (const amount of [0.07, 19.99, 333.33, 1234.56, 99999.99, 2500000])
      assert.equal(fromMinor(toMinor(amount)), amount);
  });
});

describe("sum", () => {
  it("adds amounts exactly where floats would drift", () => {
    assert.equal(sum([0.1, 0.2]), 0.3);
    assert.equal(sum([10.1, 20.2]), 30.3);
    assert.equal(sum(Array(10).fill(0.1)), 1);
  });

  it("adds installment shares 33.33 + 33.33 + 33.34 to exactly 100 (plan validation relies on it)", () => {
    assert.equal(sum([33.33, 33.33, 33.34]), 100);
    assert.notEqual(sum([33.33, 33.33, 33.33]), 100);
  });

  it("totals a carry-forward of unpaid balances given as numeric strings", () => {
    assert.equal(sum(["12500.50", "7499.50", "0.01"]), 20000.01);
  });

  it("is 0 for no amounts and skips nulls", () => {
    assert.equal(sum([]), 0);
    assert.equal(sum([null, 5, undefined]), 5);
  });

  it("handles negative amounts (reversals)", () => {
    assert.equal(sum([1000, -250.25, -749.75]), 0);
  });
});

describe("subtract", () => {
  it("subtracts exactly", () => {
    assert.equal(subtract(0.3, 0.1), 0.2);
    assert.equal(subtract(45000, 12345.67), 32654.33);
  });

  it("goes below zero (callers clamp balances themselves)", () => {
    assert.equal(subtract(100, 100.01), -0.01);
  });
});

describe("percentOf", () => {
  it("rounds half up to the paisa", () => {
    assert.equal(percentOf(1999.99, 12.5), 250);
    assert.equal(percentOf(0.05, 50), 0.03);
    assert.equal(percentOf(0.03, 50), 0.02);
  });

  it("takes fractional percentages such as a 33.33% sibling concession", () => {
    assert.equal(percentOf(1000, 33.33), 333.3);
    assert.equal(percentOf(45000, 7.5), 3375);
  });

  it("gives the whole amount at 100% and nothing at 0%", () => {
    assert.equal(percentOf(12345.67, 100), 12345.67);
    assert.equal(percentOf(12345.67, 0), 0);
  });

  it("rounds a negative half paisa towards zero (Math.round)", () => {
    assert.equal(percentOf(-0.03, 50), -0.01);
  });
});

describe("max", () => {
  it("returns the larger amount, compared in paise", () => {
    assert.equal(max(100, 99.99), 100);
    assert.equal(max(0.1 + 0.2, 0.31), 0.31);
  });

  it("returns the first argument on a tie, unchanged (not normalised)", () => {
    assert.equal(max("100.00", 100), "100.00");
    assert.equal(max(0.1 + 0.2, 0.3), 0.1 + 0.2);
  });
});

describe("isPositive", () => {
  it("is true from one paisa up", () => {
    assert.equal(isPositive(0.01), true);
    assert.equal(isPositive("1500.00"), true);
  });

  it("is false for zero, negatives, null and sub-paisa dust", () => {
    assert.equal(isPositive(0), false);
    assert.equal(isPositive(-5), false);
    assert.equal(isPositive(null), false);
    assert.equal(isPositive(0.004), false);
  });
});
