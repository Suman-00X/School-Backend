import { created, ok } from "../../../../common/http/responses.js";
import { MODE_TEXT } from "../services/attendanceMode.service.js";
import { attendancePolicyService, attendanceService } from "../services/attendance.service.js";
import { coverService } from "../services/cover.service.js";
import { missingRegisterService } from "../services/missingRegisters.service.js";
import { plural } from "../../../../common/utils/format.util.js";

const windowText = policy =>
  policy.editWindowDays === 0 ? "the same day" : `${plural(policy.editWindowDays, "day")} after the date`;

/* "from 2026-10-18 the school takes attendance period by period" */
const changeText = change => `from ${change.effectiveFrom} the school takes attendance ${MODE_TEXT[change.mode]}`;

export const attendanceController = {
  getPolicy: async (req, res) => {
    const policy = await attendancePolicyService.get(req.context);
    return ok(
      res,
      policy,
      `Registers can be changed until ${windowText(policy)}. Attendance is taken ${MODE_TEXT[policy.mode]}.`
    );
  },

  updatePolicy: async (req, res) => {
    const policy = await attendancePolicyService.update(req.context, req.body);
    const change = policy.change ? `; ${changeText(policy.change)}` : "";
    return ok(res, policy, `Attendance policy updated: registers lock after ${windowText(policy)}${change}`);
  },

  /* 201 for a new register, 200 when an existing one was retaken */
  record: async (req, res) => {
    const result = await attendanceService.record(req.context, req.body);
    const which = result.session.kind === "DAY" ? "Attendance" : `${result.session.label} attendance`;
    const message = `${which} ${result.created ? "recorded" : "updated"} for ${plural(result.summary.marked, "student")}${
      result.overridden ? " (locked register changed by override)" : ""
    }`;
    return result.created ? created(res, result, message) : ok(res, result, message);
  },

  removeMark: async (req, res) => {
    const result = await attendanceService.removeMark(req.context, { ...req.query, studentId: req.params.studentId });
    const message = `Mark removed from the ${result.label.toLowerCase()} register of ${result.date}${
      result.registerRemoved ? ": it was the last one, so the register is no longer taken" : ""
    }${result.overridden ? " (locked register changed by override)" : ""}`;
    return ok(res, result, message);
  },

  register: async (req, res) =>
    ok(res, await attendanceService.register(req.context, req.query), "Attendance register retrieved successfully"),

  summary: async (req, res) =>
    ok(
      res,
      await attendanceService.sectionSummary(req.context, req.query),
      "Attendance summary retrieved successfully"
    ),

  missingRegisters: async (req, res) => {
    const result = await missingRegisterService.list(req.context, req.query);
    const message = result.total
      ? `${plural(result.total, "register")} not taken from ${result.from} to ${result.to}`
      : `Every expected register was taken from ${result.from} to ${result.to}`;
    return ok(res, result, message);
  },

  coverSections: async (req, res) => {
    const result = await coverService.sections(req.context);
    const message =
      result.mode === "PERIOD_WISE"
        ? `${plural(result.sections.length, "section")} ${result.sections.length === 1 ? "takes" : "take"} attendance by period today`
        : `The school takes attendance ${MODE_TEXT[result.mode]} today: there are no period registers to cover`;
    return ok(res, result, message);
  },

  coverSection: async (req, res) => {
    const result = await coverService.section(req.context, req.params.sectionId);
    const open = result.periods.filter(period => !period.taken && !period.free).length;
    const free = result.periods.filter(period => period.free).length;
    return ok(
      res,
      result,
      `${result.section.label} today: ${open} of ${plural(result.periods.length, "period register")} not taken yet${
        free ? `, ${plural(free, "free period")}` : ""
      }`
    );
  },

  student: async (req, res) =>
    ok(
      res,
      await attendanceService.studentAttendance(req.context, req.params.studentId, req.query),
      "Student attendance retrieved successfully"
    )
};
