/* Absence alert wording (communication/shared/templates/messages.js): "today" only for
   today's register, "yesterday" for the day before, else the day itself; dates read as
   "31 Jul 2026" in the text and in the SMS template variable.

     node --test test/unit/communication/absence-messages.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { messages } from "../../../src/modules/communication/shared/templates/messages.js";

const today = "2026-12-09";

describe("absence alert wording", () => {
  it("says today only for today's register", () => {
    const m = messages.attendanceAbsent({ studentName: "Tara Iyer", date: today, today });
    assert.equal(m.title, "Tara Iyer was absent today");
    assert.equal(m.body, "Tara Iyer was marked absent on 9 Dec 2026. Please contact the school if this is unexpected.");
    assert.equal(m.template.variables.date, "9 Dec 2026");
  });

  it("says yesterday, or names the day, for an older register", () => {
    assert.equal(
      messages.attendanceAbsent({ studentName: "Tara Iyer", date: "2026-12-08", today }).title,
      "Tara Iyer was absent yesterday"
    );
    assert.equal(
      messages.attendanceAbsent({ studentName: "Tara Iyer", date: "2026-07-31", today }).title,
      "Tara Iyer was absent on 31 Jul 2026"
    );
    assert.equal(
      messages.attendanceAbsent({ studentName: "Tara Iyer", date: "2026-07-31" }).title,
      "Tara Iyer was absent on 31 Jul 2026",
      "without the school's today it names the day"
    );
  });

  it("words sessions and periods the same way", () => {
    const session = (date, s = "afternoon") =>
      messages.attendanceAbsentSession({ studentName: "Tara Iyer", date, session: s, today }).title;
    assert.equal(session(today), "Tara Iyer was absent in the afternoon session");
    assert.equal(session("2026-12-08"), "Tara Iyer was absent in the afternoon session yesterday");
    const periods = (date, list) => messages.attendanceAbsentPeriods({ studentName: "Tara Iyer", date, periods: list, today });
    assert.equal(periods(today, ["Period 1 (Science)"]).title, "Tara Iyer missed a class today");
    const old = periods("2026-08-06", ["Period 1 (Science)", "Period 3"]);
    assert.equal(old.title, "Tara Iyer missed 2 classes on 6 Aug 2026");
    assert.equal(old.template.variables.periods, "periods 1, 3");
    assert.equal(old.template.variables.date, "6 Aug 2026");
  });
});
