/* Shared attendance helpers: section and period loading, closures, edit-window locks, display names
   and register views */
import { notFound, forbidden, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays, minDate } from "../../../../common/utils/date.util.js";
import { accountService } from "../../../users/accounts/index.js";
import { academicYearService } from "../../academic-years/index.js";
import { calendarService } from "../../calendar/index.js";
import { sectionService } from "../../sections/index.js";
import { periodService } from "../../timetable/index.js";
import { attendancePolicyRepository } from "../repositories/attendance.repository.js";
import { registerKey } from "./attendanceCalculation.service.js";

const CLOSURE_LABELS = {
  WEEKLY_OFF: "a weekly off day",
  HOLIDAY: "a holiday",
  VACATION: "a vacation day",
  OUTSIDE_ACADEMIC_YEAR: "outside the academic year"
};

export const sectionLabel = section => `${section.class?.className}-${section.sectionName}`;
export const sectionView = section => ({
  id: section.id,
  sectionName: section.sectionName,
  className: section.class?.className
});

export const loadSection = async (ctx, sectionId) => {
  const section = await sectionService.findById(ctx, sectionId);
  if (!section) throw notFound("Section");
  const academicYear = await academicYearService.findById(ctx, section.academicYearId);
  return { section, academicYear };
};

/* Why the school is closed on a date ("a holiday" …), or null on a working day */
export const closureOf = async (ctx, academicYear, date) => {
  const closure = await calendarService.closureOn(ctx, academicYear, date);
  return closure ? (CLOSURE_LABELS[closure] ?? closure) : null;
};

/* Locked once the edit window after the date has passed */
export const lockState = (policy, date, today) => {
  const lastEditable = addDays(date, policy.editWindowDays);
  return { locked: lastEditable < today, editableUntil: lastEditable };
};

/* A locked register (or free period): override roles only, with a reason -> the override
   to record (or null) */
export const checkLock = (ctx, policy, date, today, overrideReason) => {
  const { locked, editableUntil } = lockState(policy, date, today);
  if (!locked) return null;
  if (!policy.overrideRoles.includes(ctx.role)) {
    throw forbidden(
      `The register for ${date} was locked after ${editableUntil}. Only ${policy.overrideRoles.join(" or ")} can change it now.`
    );
  }
  if (!overrideReason) throw unprocessable(`The register for ${date} is locked: give an overrideReason to change it`);
  return { lockOverrideReason: overrideReason, lockOverriddenBy: ctx.userId, lockOverriddenAt: new Date() };
};

/* The policy row in a write transaction. Mode changes start tomorrow at the earliest, so
   only a write for today can meet one (made just before midnight): it waits FOR SHARE
   behind it, and vice versa */
export const policyForWrite = (ctx, policyId, date, today, tx) =>
  date === today
    ? attendancePolicyRepository.lock(ctx.tenantId, policyId, { dbc: tx, strength: "share" })
    : attendancePolicyRepository.findById(ctx.tenantId, policyId, { dbc: tx });

/* A period of the bell schedule that is not a break -> period */
export const periodOf = async (ctx, section, periodNumber) => {
  const period = (await periodService.findAllInYear(ctx, section.academicYearId)).find(
    p => p.periodNumber === periodNumber
  );
  if (!period) throw unprocessable(`Period ${periodNumber} is not in the bell schedule of the academic year`);
  if (period.isBreak) throw unprocessable(`${period.name} is a break: no register is taken in it`);
  return period;
};

/* Display names of accounts, people who have left included -> Map(userId -> name) */
export const namesOf = async (ctx, userIds) => {
  const ids = [...new Set(userIds.filter(Boolean))];
  const accounts = await accountService.findAnyByIds(ctx, ids);
  return new Map(accounts.map(user => [user.id, `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || null]));
};

/* A free period, as shown with the day's registers (names: from namesOf) */
export const freeView = (free, names) => ({
  id: free.id,
  reason: free.reason,
  markedBy: free.markedBy,
  markedByName: names?.get(free.markedBy) ?? null,
  markedAt: free.markedAt
});

/* A lock override of a register or free period, or null */
export const overrideView = (row, names) =>
  row.lockOverriddenAt
    ? {
        reason: row.lockOverrideReason,
        by: row.lockOverriddenBy,
        byName: names?.get(row.lockOverriddenBy) ?? null,
        at: row.lockOverriddenAt
      }
    : null;

/* "Period 2 (English)", "Forenoon" … */
export const registerLabel = ({ kind, periodNumber, periodName, subjectName }) => {
  if (kind === "PERIOD") return `${periodName ?? `Period ${periodNumber}`}${subjectName ? ` (${subjectName})` : ""}`;
  return { DAY: "Day", FORENOON: "Forenoon", AFTERNOON: "Afternoon" }[kind];
};

export const groupBy = (rows, keyOf) => {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
};

/* Marks grouped per student and day: Map("studentId|date" -> Map(registerKey -> mark)) */
export const marksByStudentDay = marks => {
  const byDay = new Map();
  for (const mark of marks) {
    const key = `${mark.studentId}|${mark.date}`;
    if (!byDay.has(key)) byDay.set(key, new Map());
    byDay.get(key).set(registerKey(mark), mark);
  }
  return byDay;
};

export const NO_MARKS = new Map();

/* The working days of [from, to] (defaults: year start..today) */
export const rangeOf = async (ctx, academicYear, { from, to }) => {
  const today = await tenantToday(ctx.tenantId);
  return calendarService.workingDays(ctx, academicYear, from ?? academicYear.startDate, minDate(to ?? today, today));
};
