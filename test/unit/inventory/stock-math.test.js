/* Stock arithmetic (inventory/shared/utils/stockMath.util.js): quantities in thousandths
   (2.5 KG, 0.125 L), line values and weighted average cost exact to the paisa with half-up
   rounding, and values too large for float products.

     node --test test/unit/inventory/stock-math.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addQuantity,
  formatQuantity,
  fromMilli,
  isWhole,
  lineValue,
  toMilli,
  weightedAverage
} from "../../../src/modules/inventory/shared/utils/stockMath.util.js";

describe("stock: quantities", () => {
  it("keeps quantities in thousandths", () => {
    assert.equal(toMilli(2.5), 2500);
    assert.equal(toMilli("0.125"), 125);
    assert.equal(toMilli(null), 0);
    assert.equal(fromMilli(1234), 1.234);
  });

  it("adds and removes without float drift", () => {
    assert.equal(addQuantity(0.1, 0.2), 0.3);
    assert.equal(addQuantity(10, -2.75), 7.25);
    assert.equal(addQuantity(1.001, -1.001), 0);
  });

  it("tells whole quantities from fractional ones", () => {
    assert.equal(isWhole(3), true);
    assert.equal(isWhole("12.000"), true);
    assert.equal(isWhole(2.5), false);
    assert.equal(isWhole(0.001), false);
  });

  it("formats a quantity with its unit", () => {
    assert.equal(formatQuantity("3.000", "PCS"), "3 PCS");
    assert.equal(formatQuantity(2.5, "KG"), "2.5 KG");
  });
});

describe("stock: values", () => {
  it("values a line to the paisa, half up", () => {
    assert.equal(lineValue(2.5, 10.01), 25.03); /* 25.025 -> 25.03 */
    assert.equal(lineValue(3, 33.33), 99.99);
    assert.equal(lineValue(0.333, 1), 0.33);
    assert.equal(lineValue(0.335, 1), 0.34);
  });

  it("values an issue (negative quantity) as a positive amount", () => {
    assert.equal(lineValue(-4, 12.5), 50);
  });

  it("stays exact for values beyond float precision (BigInt products)", () => {
    /* 99,999.999 units at Rs 99,99,999.99 each = 999,99,99,889.99 (rounded half up) */
    assert.equal(lineValue(99999.999, 9999999.99), 999999989000);
  });
});

describe("stock: weighted average cost", () => {
  it("averages the stock on hand and the receipt by quantity", () => {
    /* 10 at 50 + 30 at 60 -> 2300 / 40 = 57.50 */
    assert.equal(weightedAverage({ stockOnHand: 10, averageUnitCost: 50 }, 30, 60), 57.5);
  });

  it("rounds the average once, half up, to the paisa", () => {
    /* (3 x 10 + 1 x 10.01) / 4 = 10.0025 -> 10.00; (1 x 10 + 1 x 10.01) / 2 = 10.005 -> 10.01 */
    assert.equal(weightedAverage({ stockOnHand: 3, averageUnitCost: 10 }, 1, 10.01), 10);
    assert.equal(weightedAverage({ stockOnHand: 1, averageUnitCost: 10 }, 1, 10.01), 10.01);
  });

  it("weights fractional quantities", () => {
    /* 2.5 KG at 80 + 0.5 KG at 98 -> (200 + 49) / 3 = 83.00 */
    assert.equal(weightedAverage({ stockOnHand: 2.5, averageUnitCost: 80 }, 0.5, 98), 83);
  });

  it("takes the receipt's cost when nothing (or less than nothing) is in stock", () => {
    assert.equal(weightedAverage({ stockOnHand: 0, averageUnitCost: 50 }, 5, 72.345), 72.35);
    assert.equal(weightedAverage({ stockOnHand: -2, averageUnitCost: 50 }, 5, 70), 70);
  });
});
