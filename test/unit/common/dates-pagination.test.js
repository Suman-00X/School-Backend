/* Calendar helpers (common/utils/date.util.js) and page metadata (pagination.util.js):
   "today" in Asia/Kolkata around UTC midnight and the 1 April academic-year boundary (the
   clock is mocked), day and month arithmetic across month ends, leap years and the
   April-March school year, and page counts.

     node --test test/unit/common/dates-pagination.test.js */
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  addDays,
  addMonths,
  dayOfWeek,
  daysBetween,
  eachDay,
  hourIn,
  isoWeekday,
  maxDate,
  minDate,
  timeIn,
  toYearYY,
  todayIn
} from "../../../src/common/utils/date.util.js";
import { buildPageMeta } from "../../../src/common/utils/pagination.util.js";

const IST = "Asia/Kolkata";
const at = iso => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: Date.parse(iso) });
};

describe("todayIn / hourIn / timeIn (clock mocked)", () => {
  afterEach(() => mock.timers.reset());

  it("is already tomorrow in India from 18:30 UTC (IST is UTC+5:30)", () => {
    at("2026-10-16T18:29:59Z");
    assert.equal(todayIn(IST), "2026-10-16");
    at("2026-10-16T18:30:00Z");
    assert.equal(todayIn(IST), "2026-10-17");
    assert.equal(todayIn("UTC"), "2026-10-16");
  });

  it("crosses into the new academic year at IST midnight on 1 April, while UTC is still 31 March", () => {
    at("2026-03-31T18:29:59Z");
    assert.equal(todayIn(IST), "2026-03-31");
    at("2026-03-31T18:30:00Z");
    assert.equal(todayIn(IST), "2026-04-01");
    assert.equal(todayIn(), "2026-03-31");
  });

  it("is New Year in India five and a half hours before UTC", () => {
    at("2025-12-31T18:30:00Z");
    assert.equal(todayIn(IST), "2026-01-01");
    assert.equal(todayIn("UTC"), "2025-12-31");
  });

  it("is the same date at UTC midnight (05:30 IST)", () => {
    at("2026-06-01T00:00:00Z");
    assert.equal(todayIn(IST), "2026-06-01");
    assert.equal(hourIn(IST), 5);
    assert.equal(timeIn(IST), "05:30:00");
  });

  it("gives a 29 February on a leap day", () => {
    at("2028-02-29T12:00:00Z");
    assert.equal(todayIn(IST), "2028-02-29");
  });

  it("reports hours 0-23 (h23: midnight is 0, never 24)", () => {
    at("2026-06-01T18:30:00Z");
    assert.equal(hourIn(IST), 0);
    assert.equal(timeIn(IST), "00:00:00");
    at("2026-06-01T18:29:59Z");
    assert.equal(hourIn(IST), 23);
    assert.equal(timeIn(IST), "23:59:59");
  });

  it("formats time with zero padding so it compares with Postgres time columns as text", () => {
    at("2026-06-01T03:35:07Z");
    assert.equal(timeIn(IST), "09:05:07");
    assert.ok(timeIn(IST) < "10:00:00");
  });
});

describe("toYearYY", () => {
  it("takes the first four characters of a date string", () => {
    assert.equal(toYearYY("2026-06-01"), "26");
    assert.equal(toYearYY("2000-04-01"), "00");
    assert.equal(toYearYY("2009-04-01"), "09");
  });

  it("takes a Date or a timestamp by its UTC year", () => {
    assert.equal(toYearYY(new Date("2026-06-01T00:00:00Z")), "26");
    assert.equal(toYearYY(Date.parse("2031-01-01T00:00:00Z")), "31");
    /* 20:00 UTC on 31 December is already 1 January in India; the UTC year is used */
    assert.equal(toYearYY(new Date("2026-12-31T20:00:00Z")), "26");
  });
});

describe("dayOfWeek / isoWeekday", () => {
  it("names the weekday of a calendar date regardless of the machine's time zone", () => {
    assert.equal(dayOfWeek("2026-08-15"), 6); // Independence Day 2026: Saturday
    assert.equal(dayOfWeek("2026-01-26"), 1); // Republic Day 2026: Monday
    assert.equal(dayOfWeek("2026-10-02"), 5); // Gandhi Jayanti 2026: Friday
  });

  it("maps Sunday to 7 in ISO numbering, other days unchanged", () => {
    assert.equal(dayOfWeek("2026-04-05"), 0);
    assert.equal(isoWeekday("2026-04-05"), 7);
    assert.equal(isoWeekday("2026-08-15"), 6);
    assert.equal(isoWeekday("2026-01-26"), 1);
  });
});

describe("addDays", () => {
  it("rolls over month and year ends both ways", () => {
    assert.equal(addDays("2026-04-30", 1), "2026-05-01");
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(addDays("2026-01-01", -1), "2025-12-31");
    assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  });

  it("follows the Gregorian leap rules (2024 and 2000 leap, 2026 and 2100 not)", () => {
    assert.equal(addDays("2024-02-28", 1), "2024-02-29");
    assert.equal(addDays("2026-02-28", 1), "2026-03-01");
    assert.equal(addDays("2000-02-28", 1), "2000-02-29");
    assert.equal(addDays("2100-02-28", 1), "2100-03-01");
  });

  it("adds zero and large spans", () => {
    assert.equal(addDays("2026-06-01", 0), "2026-06-01");
    assert.equal(addDays("2026-04-01", 364), "2027-03-31"); // a whole 2026-27 school year
    assert.equal(addDays("2027-04-01", 365), "2028-03-31"); // 2027-28 includes 29 Feb 2028
  });
});

describe("addMonths", () => {
  it("clamps to the last day of a shorter month", () => {
    assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
    assert.equal(addMonths("2024-01-31", 1), "2024-02-29");
    assert.equal(addMonths("2026-03-31", 1), "2026-04-30");
    assert.equal(addMonths("2026-03-31", -1), "2026-02-28");
  });

  it("crosses year boundaries both ways", () => {
    assert.equal(addMonths("2026-11-15", 3), "2027-02-15");
    assert.equal(addMonths("2026-01-15", -2), "2025-11-15");
    assert.equal(addMonths("2026-06-10", 12), "2027-06-10");
    assert.equal(addMonths("2026-06-10", 0), "2026-06-10");
  });

  it("walks an April-March school year month by month (monthly fee due dates)", () => {
    const dues = Array.from({ length: 12 }, (_, i) => addMonths("2026-04-10", i));
    assert.equal(dues[0], "2026-04-10");
    assert.equal(dues[8], "2026-12-10");
    assert.equal(dues[9], "2027-01-10");
    assert.equal(dues[11], "2027-03-10");
  });

  it("drifts when chained from a clamped date (callers should add from the original date)", () => {
    assert.equal(addMonths(addMonths("2026-01-31", 1), 1), "2026-03-28");
    assert.equal(addMonths("2026-01-31", 2), "2026-03-31");
  });
});

describe("eachDay", () => {
  it("lists dates inclusive at both ends across a month end", () => {
    assert.deepEqual(eachDay("2026-02-27", "2026-03-02"), ["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
  });

  it("gives one day for an equal range and none for a reversed one", () => {
    assert.deepEqual(eachDay("2026-06-01", "2026-06-01"), ["2026-06-01"]);
    assert.deepEqual(eachDay("2026-06-02", "2026-06-01"), []);
  });

  it("covers a leap February", () => {
    assert.equal(eachDay("2028-02-01", "2028-02-29").length, 29);
  });
});

describe("daysBetween / maxDate / minDate", () => {
  it("counts whole days, signed", () => {
    assert.equal(daysBetween("2026-04-01", "2027-03-31"), 364);
    assert.equal(daysBetween("2024-02-01", "2024-03-01"), 29);
    assert.equal(daysBetween("2026-06-10", "2026-06-01"), -9);
    assert.equal(daysBetween("2026-06-01", "2026-06-01"), 0);
  });

  it("compares ISO date strings by text, which is calendar order", () => {
    assert.equal(maxDate("2026-04-01", "2026-03-31"), "2026-04-01");
    assert.equal(minDate("2026-04-01", "2026-03-31"), "2026-03-31");
    assert.equal(maxDate("2026-12-01", "2027-01-01"), "2027-01-01");
  });
});

describe("buildPageMeta", () => {
  it("rounds the page count up", () => {
    assert.deepEqual(buildPageMeta(2, 20, 41), { page: 2, limit: 20, total: 41, totalPages: 3 });
    assert.equal(buildPageMeta(1, 20, 40).totalPages, 2);
    assert.equal(buildPageMeta(1, 100, 1).totalPages, 1);
  });

  it("reports one page for an empty list, so 'page 1 of 1' never reads 'of 0'", () => {
    assert.deepEqual(buildPageMeta(1, 20, 0), { page: 1, limit: 20, total: 0, totalPages: 1 });
  });

  it("echoes a page past the end without correcting it", () => {
    assert.deepEqual(buildPageMeta(9, 20, 5), { page: 9, limit: 20, total: 5, totalPages: 1 });
  });
});
