/* Exam eligibility for admit cards (exam-eligibility/services/examEligibility.service.js):
   the attendance rule (75% by default, at the boundary, no working day yet), the overdue-fees
   rule compared in paise, exemptions overriding both, the reasons shown, and the dates an
   exam is judged on (attendance frozen the day before it starts).

     node --test test/unit/academics/exam-eligibility.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isolateModules } from "./helpers/isolate.js";

const SERVICE = "src/modules/academics/exam-eligibility/services/examEligibility.service.js";
const load = isolateModules({
  files: {
    [SERVICE]: [
      "../../../../common/money/money.js",
      "../../../../common/utils/date.util.js",
      "../../../../common/utils/format.util.js"
    ]
  }
});
const { judge, judgedOn } = await load(SERVICE);

const POLICY = {
  attendanceRuleEnabled: true,
  minAttendancePercentage: 75,
  duesRuleEnabled: true,
  maxOverdueAmount: "0.00"
};
const verdict = (student, policy = {}) => judge({ ...POLICY, ...policy }, { overdue: 0, exemption: null, ...student });

describe("exam eligibility: attendance rule", () => {
  it("is met at exactly the required 75%", () => {
    const result = verdict({ percentage: 75 });
    assert.deepEqual(result.attendance, { percentage: 75, required: 75, met: true });
    assert.equal(result.eligible, true);
    assert.deepEqual(result.reasons, []);
  });

  it("is not met at 74.9%, with the reason shown", () => {
    const result = verdict({ percentage: 74.9 });
    assert.equal(result.attendance.met, false);
    assert.equal(result.eligible, false);
    assert.deepEqual(result.reasons, ["Attendance 74.9% is below the required 75%"]);
  });

  it("compares the unrounded percentage: 74.95% (shown as 75%) is not met", () => {
    const result = verdict({ percentage: 75, exactPercentage: 74.95 });
    assert.deepEqual(result.attendance, { percentage: 75, required: 75, met: false });
    assert.equal(result.eligible, false);
    assert.deepEqual(result.reasons, ["Attendance 74.95% is below the required 75%"]);
    assert.equal(verdict({ percentage: 75, exactPercentage: 75 }).attendance.met, true);
  });

  it("never blocks before any working day has passed (no percentage)", () => {
    assert.equal(verdict({ percentage: null }).attendance.met, true);
  });

  it("is ignored when switched off (required shown as null)", () => {
    const result = verdict({ percentage: 10 }, { attendanceRuleEnabled: false });
    assert.deepEqual(result.attendance, { percentage: 10, required: null, met: true });
  });

  it("follows the school's own minimum", () => {
    assert.equal(verdict({ percentage: 70 }, { minAttendancePercentage: 60 }).eligible, true);
    assert.equal(verdict({ percentage: 80 }, { minAttendancePercentage: 85 }).eligible, false);
  });
});

describe("exam eligibility: overdue fees rule", () => {
  it("allows nothing overdue by default", () => {
    const result = verdict({ percentage: 90, overdue: 1 });
    assert.deepEqual(result.dues, { overdue: 1, allowed: "0.00", met: false });
    assert.deepEqual(result.reasons, ["Overdue fees of ₹1.00 are above the allowed ₹0.00"]);
  });

  it("allows up to the limit, compared in paise", () => {
    assert.equal(verdict({ percentage: 90, overdue: "500.00" }, { maxOverdueAmount: 500 }).dues.met, true);
    assert.equal(verdict({ percentage: 90, overdue: 500.01 }, { maxOverdueAmount: "500.00" }).dues.met, false);
    /* Less than half a paisa rounds away */
    assert.equal(verdict({ percentage: 90, overdue: 0.004 }).dues.met, true);
  });

  it("is ignored when switched off", () => {
    const result = verdict({ percentage: 90, overdue: 25000 }, { duesRuleEnabled: false });
    assert.deepEqual([result.dues.met, result.dues.allowed, result.eligible], [true, null, true]);
  });

  it("lists both reasons when both rules fail", () => {
    const result = verdict({ percentage: 60, overdue: 1200 });
    assert.equal(result.reasons.length, 2);
    assert.equal(result.meetsRules, false);
  });
});

describe("exam eligibility: exemptions", () => {
  const exemption = { reason: "Medical certificate", grantedBy: "u-principal", createdAt: "2026-11-01T10:00:00Z" };

  it("makes a student eligible whatever the rules say, keeping the reasons", () => {
    const result = verdict({ percentage: 50, overdue: 3000, exemption });
    assert.deepEqual([result.meetsRules, result.eligible], [false, true]);
    assert.deepEqual(result.exemption, {
      reason: "Medical certificate",
      grantedBy: "u-principal",
      grantedAt: "2026-11-01T10:00:00Z"
    });
    assert.equal(result.reasons.length, 2);
  });

  it("is null when there is none", () => {
    assert.equal(verdict({ percentage: 90 }).exemption, null);
  });
});

describe("exam eligibility: the dates judged on", () => {
  it("counts attendance up to today before the exam", () => {
    assert.deepEqual(judgedOn({ startDate: "2026-11-10" }, "2026-11-05"), {
      attendanceThrough: "2026-11-05",
      duesAsOf: "2026-11-05"
    });
  });

  it("freezes attendance on the day before the exam once it has begun", () => {
    assert.equal(judgedOn({ startDate: "2026-11-10" }, "2026-11-10").attendanceThrough, "2026-11-09");
    assert.equal(judgedOn({ startDate: "2026-11-10" }, "2026-11-20").attendanceThrough, "2026-11-09");
    assert.equal(judgedOn({ startDate: "2026-11-10" }, "2026-11-20").duesAsOf, "2026-11-20");
  });

  it("crosses a month boundary", () => {
    assert.equal(judgedOn({ startDate: "2027-03-01" }, "2027-03-05").attendanceThrough, "2027-02-28");
  });

  it("uses today for an exam without a start date", () => {
    assert.equal(judgedOn({ startDate: null }, "2026-11-05").attendanceThrough, "2026-11-05");
  });
});
