/* Human-readable codes for people (users/shared/utils/codes.util.js) on an in-memory counters
   table: admission numbers ADM<yy>-<serial> per admitting year (growing past 9999), student
   codes per year and class, teacher/staff codes by joining year, parent codes by registration
   year, and the year used when no date is given (clock mocked, around IST New Year).

     node --test test/unit/users/codes.test.js */
import "../common/offline-env.js";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  admissionNumberScope,
  formatAdmissionNumber,
  nextAdmissionNumber,
  nextParentCode,
  nextStaffCode,
  nextStudentCode,
  nextTeacherCode
} from "../../../src/modules/users/shared/utils/codes.util.js";
import { fakeCounters } from "../common/fake-counters.js";

describe("admission numbers", () => {
  it("formats ADM<yy>-<4-digit serial>", () => {
    assert.equal(formatAdmissionNumber("26", 1), "ADM26-0001");
    assert.equal(formatAdmissionNumber("26", 457), "ADM26-0457");
    assert.equal(formatAdmissionNumber("09", 9999), "ADM09-9999");
  });

  it("grows past 9999 instead of wrapping or truncating", () => {
    assert.equal(formatAdmissionNumber("26", 10000), "ADM26-10000");
  });

  it("numbers each admitting year in its own scope", () => {
    assert.equal(admissionNumberScope("26"), "ADMISSION-26");
    assert.notEqual(admissionNumberScope("26"), admissionNumberScope("27"));
  });

  it("counts up within a year and restarts at 0001 for the next year", async () => {
    const { dbc } = fakeCounters();
    assert.equal(await nextAdmissionNumber("t1", "26", { dbc }), "ADM26-0001");
    assert.equal(await nextAdmissionNumber("t1", "26", { dbc }), "ADM26-0002");
    assert.equal(await nextAdmissionNumber("t1", "27", { dbc }), "ADM27-0001");
    assert.equal(await nextAdmissionNumber("t1", "26", { dbc }), "ADM26-0003");
  });

  it("keeps each school's numbers apart (database per school, but also per tenant id)", async () => {
    const { dbc } = fakeCounters();
    await nextAdmissionNumber("t1", "26", { dbc });
    assert.equal(await nextAdmissionNumber("t2", "26", { dbc }), "ADM26-0001");
  });
});

describe("student codes", () => {
  it("formats STU<yy>-<class order>-<6-digit serial>", async () => {
    const { dbc } = fakeCounters();
    assert.equal(await nextStudentCode("t1", { yearYY: "26", classSequence: 1 }, { dbc }), "STU26-1-000001");
    assert.equal(await nextStudentCode("t1", { yearYY: "26", classSequence: 1 }, { dbc }), "STU26-1-000002");
  });

  it("numbers each class of each year separately (Class 12 does not share Class 1's serial)", async () => {
    const { dbc } = fakeCounters();
    await nextStudentCode("t1", { yearYY: "26", classSequence: 1 }, { dbc });
    assert.equal(await nextStudentCode("t1", { yearYY: "26", classSequence: 12 }, { dbc }), "STU26-12-000001");
    assert.equal(await nextStudentCode("t1", { yearYY: "27", classSequence: 1 }, { dbc }), "STU27-1-000001");
  });
});

describe("teacher, staff and parent codes", () => {
  afterEach(() => mock.timers.reset());

  it("teacher codes follow the joining year, from a date string or a Date", async () => {
    const { dbc } = fakeCounters();
    assert.equal(await nextTeacherCode("t1", "2024-07-15", { dbc }), "TCHR24-000001");
    assert.equal(await nextTeacherCode("t1", new Date("2024-01-02T00:00:00Z"), { dbc }), "TCHR24-000002");
    assert.equal(await nextTeacherCode("t1", "2025-06-01", { dbc }), "TCHR25-000001");
  });

  it("staff codes have their own series, separate from teachers", async () => {
    const { dbc } = fakeCounters();
    await nextTeacherCode("t1", "2024-07-15", { dbc });
    assert.equal(await nextStaffCode("t1", "2024-07-15", { dbc }), "STF24-000001");
    assert.equal(await nextStaffCode("t1", "2024-08-01", { dbc }), "STF24-000002");
  });

  it("without a joining date the current year is used", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-05T06:00:00Z") });
    const { dbc } = fakeCounters();
    assert.equal(await nextTeacherCode("t1", undefined, { dbc }), "TCHR26-000001");
    assert.equal(await nextStaffCode("t1", null, { dbc }), "STF26-000001");
  });

  it("parent codes default to the current year, or take the given one", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-05T06:00:00Z") });
    const { dbc } = fakeCounters();
    assert.equal(await nextParentCode("t1", undefined, { dbc }), "PRT26-000001");
    assert.equal(await nextParentCode("t1", "27", { dbc }), "PRT27-000001");
    assert.equal(await nextParentCode("t1", undefined, { dbc }), "PRT26-000002");
  });

  it("the default year is India's: just after midnight on 1 January IST it is already the new year", async () => {
    /* 20:00 UTC on 31 Dec 2026 is 01:30 IST on 1 Jan 2027 */
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T20:00:00Z") });
    const { dbc } = fakeCounters();
    assert.equal(await nextParentCode("t1", undefined, { dbc }), "PRT27-000001");
    assert.equal(await nextTeacherCode("t1", undefined, { dbc }), "TCHR27-000001");
    assert.equal(await nextStaffCode("t1", null, { dbc }), "STF27-000001");
  });

  it("is still the old year in India until 00:00 IST (18:29 UTC on 31 December)", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T18:29:00Z") });
    const { dbc } = fakeCounters();
    assert.equal(await nextParentCode("t1", undefined, { dbc }), "PRT26-000001");
    assert.equal(await nextTeacherCode("t1", "2027-01-02", { dbc }), "TCHR27-000001");
  });
});
