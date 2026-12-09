/* The school's formats (common/utils/format.util.js schoolFormatter, D-90): dates read
   "9 Dec 2026" in the school's time zone, times on its 12- or 24-hour clock, amounts with its
   currency and Indian or international grouping, SMS amounts in plain characters, and
   calendar dates in API messages made readable (readableDates).

     node --test test/unit/common/school-formats.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defaultNumberGrouping,
  defaultTimeFormat,
  formatDay,
  readableDates,
  schoolFormatter
} from "../../../src/common/utils/format.util.js";

const india = schoolFormatter({ timezone: "Asia/Kolkata", currency: "INR", country: "IN" });
const international = schoolFormatter({
  timezone: "Asia/Kolkata",
  currency: "INR",
  timeFormat: "24_HOUR",
  numberGrouping: "INTERNATIONAL"
});

describe("school formats: defaults", () => {
  it("takes the country's clock and grouping", () => {
    assert.equal(defaultTimeFormat("IN"), "12_HOUR");
    assert.equal(defaultNumberGrouping("IN"), "INDIAN");
    assert.equal(defaultTimeFormat("gb"), "24_HOUR");
    assert.equal(defaultNumberGrouping("US"), "INTERNATIONAL");
    assert.equal(defaultTimeFormat("US"), "12_HOUR");
  });

  it("formats as an Indian school when the profile says nothing", () => {
    const format = schoolFormatter();
    assert.equal(format.timeFormat, "12_HOUR");
    assert.equal(format.numberGrouping, "INDIAN");
    assert.equal(format.money(174840.64), "₹1,74,840.64");
    assert.equal(schoolFormatter(null).time("14:30:00"), "2:30 PM");
  });
});

describe("school formats: dates", () => {
  it("writes a calendar date day-month-year, never shifted", () => {
    assert.equal(formatDay("2026-12-09"), "9 Dec 2026");
    assert.equal(india.date("2026-09-01"), "1 Sep 2026", "not Intl's 'Sept'");
    assert.equal(schoolFormatter({ timezone: "America/Los_Angeles" }).date("2026-12-09"), "9 Dec 2026");
  });

  it("dates an instant in the school's time zone (after midnight IST is the next day)", () => {
    assert.equal(india.date("2026-12-08T19:00:00Z"), "9 Dec 2026");
    assert.equal(india.date(new Date("2026-12-08T18:00:00Z")), "8 Dec 2026");
    assert.equal(schoolFormatter({ timezone: "UTC" }).date("2026-12-08T19:00:00Z"), "8 Dec 2026");
  });

  it("is blank without a value and leaves text it cannot read", () => {
    assert.equal(india.date(null), "");
    assert.equal(india.date(""), "");
    assert.equal(india.date("soon"), "soon");
    assert.equal(india.dateTime(undefined), "");
  });

  it("names months in full", () => {
    assert.equal(india.month("2026-12"), "December 2026");
    assert.equal(india.month("2026-09-15"), "September 2026");
  });
});

describe("school formats: times", () => {
  it("reads a time of day on the 12-hour clock", () => {
    assert.equal(india.time("14:30:00"), "2:30 PM");
    assert.equal(india.time("09:05"), "9:05 AM");
    assert.equal(india.time("00:00:00"), "12:00 AM");
    assert.equal(india.time("12:15:00"), "12:15 PM");
  });

  it("reads a time of day on the 24-hour clock", () => {
    assert.equal(international.time("14:30:00"), "14:30");
    assert.equal(international.time("9:05"), "09:05");
    assert.equal(international.time("00:00:00"), "00:00");
  });

  it("puts an instant on the school's clock and date", () => {
    assert.equal(india.time("2026-12-09T09:00:00Z"), "2:30 PM");
    assert.equal(india.dateTime("2026-12-08T19:00:00Z"), "9 Dec 2026, 12:30 AM");
    assert.equal(international.dateTime("2026-12-09T09:00:00Z"), "9 Dec 2026, 14:30");
  });
});

describe("school formats: amounts", () => {
  it("groups the Indian way or the international way", () => {
    assert.equal(india.money(174840.64), "₹1,74,840.64");
    assert.equal(international.money(174840.64), "₹174,840.64");
    assert.equal(india.money(10000000), "₹1,00,00,000.00");
    assert.equal(international.money(10000000), "₹10,000,000.00");
  });

  it("always shows two decimals, numeric strings and negatives included", () => {
    assert.equal(india.money(36), "₹36.00");
    assert.equal(india.money("30"), "₹30.00");
    assert.equal(india.money(null), "₹0.00");
    assert.equal(india.money(-500), "-₹500.00");
  });

  it("uses the school's currency", () => {
    const dollars = schoolFormatter({ currency: "USD", country: "US" });
    assert.equal(dollars.money(1234567), "$1,234,567.00");
  });

  it("writes SMS amounts in plain characters, with the school's grouping", () => {
    assert.equal(india.plainMoney(1500), "Rs 1,500");
    assert.equal(india.plainMoney(174840.64), "Rs 1,74,840.64");
    assert.equal(international.plainMoney(174840.64), "Rs 174,840.64");
    assert.equal(schoolFormatter({ currency: "AED", country: "AE" }).plainMoney(1500.5), "AED 1,500.5");
  });

  it("groups plain numbers too", () => {
    assert.equal(india.number(174840), "1,74,840");
    assert.equal(international.number(174840), "174,840");
    assert.equal(india.number(2.345), "2.35");
  });
});

describe("readableDates (API messages)", () => {
  it("rewrites calendar dates written in prose", () => {
    assert.equal(
      readableDates("Loan renewed. Due 2026-12-23 (renewal 1)"),
      "Loan renewed. Due 23 Dec 2026 (renewal 1)"
    );
    assert.equal(
      readableDates("must be within 2026-27 (2026-04-01 to 2027-03-31); 2028-01-01 is outside it"),
      "must be within 2026-27 (1 Apr 2026 to 31 Mar 2027); 1 Jan 2028 is outside it"
    );
    assert.equal(readableDates("on 2026-12-09."), "on 9 Dec 2026.");
  });

  it("leaves codes, timestamps and file names that contain a date", () => {
    for (const text of [
      "Receipt RCPT-2026-12-0001",
      "at 2026-12-09T10:00:00Z",
      "DEMO-export-2026-12-09.tar.gz",
      "/reports/2026-12-09/x",
      "a school year 2026-27"
    ])
      assert.equal(readableDates(text), text);
    assert.equal(readableDates(null), null);
  });
});
