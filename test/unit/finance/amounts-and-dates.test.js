/* Finance display and date helpers (finance/shared/utils/money.util.js, date.util.js): receipt
   amounts in Indian digit grouping (₹1,23,456.00), and payment dates in a school's time
   zone (IST midnight boundaries, back-dated payments stored at local noon).

     node --test test/unit/finance/amounts-and-dates.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dateIn, noonIn } from "../../../src/modules/finance/shared/utils/date.util.js";
import { formatAmount } from "../../../src/modules/finance/shared/utils/money.util.js";

describe("formatAmount", () => {
  it("groups rupees the Indian way: lakhs and crores", () => {
    assert.equal(formatAmount(123456), "₹1,23,456.00");
    assert.equal(formatAmount(1234567.89), "₹12,34,567.89");
    assert.equal(formatAmount(10000000), "₹1,00,00,000.00");
  });

  it("always shows two decimals", () => {
    assert.equal(formatAmount(0), "₹0.00");
    assert.equal(formatAmount(999), "₹999.00");
    assert.equal(formatAmount(2500.5), "₹2,500.50");
  });

  it("rounds to the paisa", () => {
    assert.equal(formatAmount(1234567.891), "₹12,34,567.89");
    assert.equal(formatAmount(0.005), "₹0.01");
  });

  it("formats numeric strings from the database", () => {
    assert.equal(formatAmount("2500"), "₹2,500.00");
  });

  it("puts the sign before the symbol for negatives (refund reversals)", () => {
    assert.equal(formatAmount(-500), "-₹500.00");
  });

  it("uses another currency's symbol with Indian grouping", () => {
    assert.equal(formatAmount(1000, "USD"), "$1,000.00");
    assert.equal(formatAmount(1234567, "USD"), "$12,34,567.00");
  });
});

describe("dateIn", () => {
  it("gives the calendar date in IST (UTC+5:30)", () => {
    assert.equal(dateIn("Asia/Kolkata", "2026-10-15T18:29:59Z"), "2026-10-15");
    assert.equal(dateIn("Asia/Kolkata", "2026-10-15T18:30:00Z"), "2026-10-16");
  });

  it("defaults to UTC", () => {
    assert.equal(dateIn(undefined, "2026-10-15T23:00:00Z"), "2026-10-15");
  });

  it("accepts Date objects and epoch milliseconds", () => {
    assert.equal(dateIn("Asia/Kolkata", new Date("2027-03-31T20:00:00Z")), "2027-04-01");
    assert.equal(dateIn("UTC", Date.UTC(2028, 1, 29, 12)), "2028-02-29");
  });
});

describe("noonIn", () => {
  it("gives noon IST as 06:30 UTC", () => {
    assert.equal(noonIn("Asia/Kolkata", "2026-10-16").toISOString(), "2026-10-16T06:30:00.000Z");
  });

  it("is noon UTC by default", () => {
    assert.equal(noonIn(undefined, "2026-01-01").toISOString(), "2026-01-01T12:00:00.000Z");
  });

  it("follows daylight saving on the day it starts", () => {
    assert.equal(noonIn("America/New_York", "2026-03-08").toISOString(), "2026-03-08T16:00:00.000Z");
    assert.equal(noonIn("America/New_York", "2026-01-15").toISOString(), "2026-01-15T17:00:00.000Z");
  });

  it("keeps the date in its own zone at the extremes (UTC+14 and UTC-11)", () => {
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Kolkata", "Asia/Kathmandu"]) {
      assert.equal(dateIn(zone, noonIn(zone, "2026-10-16")), "2026-10-16", zone);
    }
  });
});
