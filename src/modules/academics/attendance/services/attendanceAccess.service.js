/* Who may take or read a register, and the checks a register must pass (mode, lesson, subject, free period) */
import { conflict, forbidden, unprocessable } from "../../../../common/http/errors.js";
import { isoWeekday } from "../../../../common/utils/date.util.js";
import { sectionSubjectService } from "../../section-subjects/index.js";
import { ATTENDANCE_MODE_KINDS, WEEKDAY_NAMES } from "../../shared/constants/academic.constants.js";
import { subjectService } from "../../subjects/index.js";
import { substitutionService } from "../../substitutions/index.js";
import { OUTSIDE_SCOPE, teachingScope } from "../../teacher-assignments/index.js";
import { timetableService } from "../../timetable/index.js";
import { attendanceFreePeriodRepository } from "../repositories/attendance.repository.js";
import { periodOf, sectionLabel } from "./attendanceHelpers.service.js";
import { MODE_TEXT } from "./attendanceMode.service.js";

const KIND_LABELS = { DAY: "daily", FORENOON: "forenoon", AFTERNOON: "afternoon", PERIOD: "period" };
const EXPECTED = {
  DAILY: "one register for the day (kind DAY)",
  TWO_SESSIONS: "a FORENOON or an AFTERNOON register",
  PERIOD_WISE: "one register per period (kind PERIOD with its periodNumber)"
};

/* The register must be one the school's mode takes on that date */
export const assertKindFits = (mode, kind, date) => {
  if (!ATTENDANCE_MODE_KINDS[mode].includes(kind)) {
    throw unprocessable(`On ${date} the school takes attendance ${MODE_TEXT[mode]}: record ${EXPECTED[mode]}`);
  }
};

/* A period register on a date -> { period, slot (the class timetabled then, or null) } */
export const lessonAt = async (ctx, section, date, periodNumber) => {
  const period = await periodOf(ctx, section, periodNumber);
  return { period, slot: await timetableService.lessonAt(ctx, section.id, isoWeekday(date), period.id) };
};

/* The subject taught: the timetable's for that weekday unless `subjectId` says otherwise
   (a substitute who taught their own subject); with no class timetabled it is required.
   A subject sent must be taught in the section or its class. */
export const subjectOf = async (ctx, section, date, { period, slot }, subjectId) => {
  if (!subjectId && !slot) {
    throw unprocessable(
      `${sectionLabel(section)} has no class in ${period.name} on ${WEEKDAY_NAMES[isoWeekday(date)]}s: send the subjectId of the subject taught`
    );
  }
  if (!subjectId || subjectId === slot?.subjectId) return slot.subject;

  const subject = await subjectService.findById(ctx, subjectId);
  if (!subject || !(await sectionSubjectService.isTaughtInClass(ctx, section, subjectId))) {
    throw unprocessable(
      `${subject?.subjectName ?? "The subject sent"} is not taught in ${sectionLabel(section)} or its class`
    );
  }
  return subject;
};

/* Is the teacher (scope) the one timetabled in the slot? Only in a year of their scope. */
const timetabledIn = (scope, section, slot) =>
  Boolean(slot?.teacherId) &&
  slot.teacherId === scope.teacherId &&
  Boolean(scope.academicYearIds?.includes(section.academicYearId));

/* Daily and half-day registers: the class teacher or the deputy class teacher.
   ADMIN/PRINCIPAL: any. */
export const assertSessionRecorder = async (ctx, section, kind) => {
  await teachingScope.assertSection(ctx, section.id);
  if (await teachingScope.leadsSection(ctx, section.id)) return;
  throw forbidden(
    `Only the class teacher of ${sectionLabel(section)} or its deputy can take its ${KIND_LABELS[kind]} register`
  );
};

/* Is the teacher (scope) planned to cover the slot on the date: its substitute, or the
   teacher in charge of an activity in it (substitution planning)? */
const plannedIn = async (ctx, scope, slot, date) => {
  if (!scope?.teacherId || !slot) return false;
  const plan = await substitutionService.planAt(ctx, { timetableSlotId: slot.id, date });
  return plan?.substituteTeacherId === scope.teacherId;
};

/* Period registers: the slot's timetabled teacher, the substitute planned for it that day,
   any subject teacher of the section, its class teacher or deputy; ADMIN and PRINCIPAL.
   When none of them can, the period is free. */
export const assertPeriodRecorder = async (ctx, section, { period, slot }, date) => {
  const scope = await teachingScope.of(ctx);
  if (!scope || timetabledIn(scope, section, slot) || (await teachingScope.canAccessSection(ctx, section.id))) return;
  if (await plannedIn(ctx, scope, slot, date)) return;
  throw forbidden(
    `Only a teacher of ${sectionLabel(section)} can take its ${period.name} register; otherwise mark the period free`
  );
};

/* Anyone but the slot's timetabled teacher stands in for them. With nobody timetabled,
   nobody is replaced. ADMIN and PRINCIPAL record for others and are never substitutes. */
export const isSubstitute = async (ctx, { slot }) => {
  const scope = await teachingScope.of(ctx);
  return Boolean(scope && slot?.teacherId && slot.teacherId !== scope.teacherId);
};

/* A free period has no register: it must be removed first */
export const assertNotFree = async (ctx, section, date, period, { dbc }) => {
  const free = await attendanceFreePeriodRepository.findAt(
    ctx.tenantId,
    { sectionId: section.id, date, periodNumber: period.periodNumber },
    { dbc }
  );
  if (free) {
    throw conflict(
      `${period.name} of ${sectionLabel(section)} on ${date} is a free period (${free.reason}): remove the free period first to take its register`
    );
  }
};

/* Outside their sections a teacher reads nothing, except the slot's timetabled teacher
   and the substitute planned for it that day: that period's register, which they take */
export const assertTimetabledReader = async (ctx, section, { date, kind, periodNumber }) => {
  const scope = await teachingScope.of(ctx);
  if (kind === "PERIOD") {
    const lessons = await timetableService.lessonsOf(ctx, section.id);
    const slot = lessons.find(l => l.weekday === isoWeekday(date) && l.period.periodNumber === periodNumber);
    if (timetabledIn(scope, section, slot) || (await plannedIn(ctx, scope, slot, date))) return;
  }
  throw forbidden(OUTSIDE_SCOPE);
};
