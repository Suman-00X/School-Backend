/* Cover needs worked out from the timetable, the calendar and who is away: one date's lessons
   needing cover, the plans still needed, who can take a lesson; the home summary and the
   coverage of a date range (the only piece that reads the timetable and the calendar) */
import { tenantNow, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays, eachDay, isoWeekday } from "../../../../common/utils/date.util.js";
import { unprocessable } from "../../../../common/http/errors.js";
import { academicYearService } from "../../academic-years/index.js";
import { calendarService } from "../../calendar/index.js";
import { timetableService } from "../../timetable/index.js";
import { substitutionRepository } from "../repositories/substitution.repository.js";
import { AWAY_TEXT, absenceService, awayIn, teacherName } from "./absence.service.js";
import { closureText, countsOf, planDetails, sectionName } from "./substitutionViews.service.js";

/* The mark that keeps the lesson's timetabled teacher from it on the date (it needs cover),
   or null. A plan for a lesson nobody is away from is "no longer needed": the absence was
   withdrawn, or the timetable changed. */
export const awayMark = (absence, lesson, date) => {
  const mark = absence.markOf(lesson.teacherId, date);
  return mark && awayIn(mark, lesson.period) ? mark : null;
};

/* The plans still needed: their lesson is on the timetable that weekday and its teacher is
   away then. Attendance honours only these. */
export const stillNeeded = async (ctx, plans) => {
  if (!plans.length) return plans;
  const dates = plans.map(plan => plan.date).sort();
  const [lessons, absence] = await Promise.all([
    timetableService.lessonsByIds(ctx, [...new Set(plans.map(plan => plan.timetableSlotId))]),
    absenceService.inRange(ctx, dates[0], dates.at(-1))
  ]);
  const lessonOf = new Map(lessons.map(lesson => [lesson.id, lesson]));
  return plans.filter(plan => {
    const lesson = lessonOf.get(plan.timetableSlotId);
    return Boolean(lesson && lesson.weekday === isoWeekday(plan.date) && awayMark(absence, lesson, plan.date));
  });
};

/* Everything about one date: its academic year, the lessons of its weekday, who is away,
   the plans, and the lessons that need cover
   -> { date, today, academicYear, closure, lessons, absence, plans, items: [{ lesson, mark, plan, ended }] } */
export const loadDay = async (ctx, date) => {
  const [academicYear, now] = await Promise.all([
    academicYearService.findContaining(ctx, date),
    tenantNow(ctx.tenantId)
  ]);
  const closure = academicYear ? await calendarService.closureOn(ctx, academicYear, date) : "OUTSIDE_ACADEMIC_YEAR";
  const day = { date, today: now.date, academicYear, closure, lessons: [], absence: null, plans: [], items: [] };
  if (closure) return day;

  const weekday = isoWeekday(date);
  const [lessons, absence, plans] = await Promise.all([
    timetableService.lessonsInYear(ctx, academicYear.id),
    absenceService.inRange(ctx, date, date),
    substitutionRepository.findInRange(ctx.tenantId, { from: date, to: date }, { with: planDetails })
  ]);
  day.lessons = lessons.filter(lesson => lesson.weekday === weekday);
  day.absence = absence;
  day.plans = plans;
  const planOf = new Map(plans.map(plan => [plan.timetableSlotId, plan]));
  const ended = period => date < now.date || (date === now.date && period.endTime <= now.time);
  for (const lesson of day.lessons) {
    const mark = awayMark(absence, lesson, date);
    if (!mark) continue;
    day.items.push({ lesson, mark, plan: planOf.get(lesson.id) ?? null, ended: ended(lesson.period) });
  }
  return day;
};

/* The lesson of the day that needs cover, or a 404/422 that says why it does not */
export const itemOf = (day, timetableSlotId) => {
  const item = day.items.find(candidate => candidate.lesson.id === timetableSlotId);
  if (item) return item;
  const lesson = day.lessons.find(candidate => candidate.id === timetableSlotId);
  if (!lesson) {
    throw unprocessable(`timetableSlotId does not refer to a lesson of the timetable on ${day.date}'s weekday`);
  }
  throw unprocessable(
    `${teacherName(lesson.teacher)} is not away for ${lesson.period.name} of ${sectionName(lesson.section)} on ${day.date}: only an absent teacher's periods are planned (record the absence or leave in Staff attendance first)`
  );
};

/* Why the teacher cannot take the lesson's period that day, or null when they can */
export const unavailability = (day, lesson, teacherId) => {
  const mark = day.absence.markOf(teacherId, day.date);
  if (mark && awayIn(mark, lesson.period)) return `they are ${AWAY_TEXT[mark.status]} then`;
  const own = day.lessons.find(other => other.teacherId === teacherId && other.periodId === lesson.periodId);
  if (own) return `they teach ${own.subject.subjectName} in ${sectionName(own.section)} then`;
  const cover = day.plans.find(
    plan =>
      plan.substituteTeacherId === teacherId && plan.periodId === lesson.periodId && plan.timetableSlotId !== lesson.id
  );
  if (cover) return `they already cover ${sectionName(cover.section)} then`;
  return null;
};

export const assertPlannable = (day, today) => {
  if (day.date < today)
    throw unprocessable("Substitutions are planned for today or a later date: a past day's plan cannot change");
  if (day.closure) throw unprocessable(`There are no classes on ${day.date}: it is ${closureText(day.closure)}`);
};

export const substitutionCoverService = {
  /* For the home page: periods still to plan today, and on the next working day */
  summary: async ctx => {
    const today = await loadDay(ctx, await tenantToday(ctx.tenantId));
    const { workingDays } = today.academicYear
      ? await calendarService.workingDays(ctx, today.academicYear, addDays(today.date, 1), addDays(today.date, 14))
      : { workingDays: [] };
    const next = workingDays[0] ? await loadDay(ctx, workingDays[0]) : null;
    const brief = day => {
      const counts = countsOf(day.items);
      return {
        date: day.date,
        needed: counts.needed,
        periods: counts.periods,
        absentTeachers: new Set(day.items.map(item => item.lesson.teacherId)).size
      };
    };
    return { ...brief(today), workingDay: !today.closure, next: next && brief(next) };
  },

  /* For attendance: how the year's lessons in [from, to] are covered
     -> Map("slotId|date" -> { away: the timetabled teacher is away then, plan | null }) */
  coverage: async (ctx, academicYear, from, to, { lessons: known } = {}) => {
    const [lessons, absence, plans] = await Promise.all([
      /* A caller that already reads the year's lessons hands them over, or the promise of them (O3) */
      known ?? timetableService.lessonsInYear(ctx, academicYear.id),
      absenceService.inRange(ctx, from, to),
      substitutionRepository.findInRange(ctx.tenantId, { from, to })
    ]);
    const coverage = new Map();
    const byWeekday = Map.groupBy(lessons, lesson => lesson.weekday);
    for (const date of eachDay(from, to)) {
      for (const lesson of byWeekday.get(isoWeekday(date)) ?? []) {
        if (awayMark(absence, lesson, date)) coverage.set(`${lesson.id}|${date}`, { away: true, plan: null });
      }
    }
    for (const plan of plans) {
      const key = `${plan.timetableSlotId}|${plan.date}`;
      coverage.set(key, { away: coverage.get(key)?.away ?? false, plan });
    }
    return coverage;
  }
};
