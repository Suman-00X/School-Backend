/* Class timetable planner: turns the request's rules and the school's data into solver input
   (lessons, fixed and pinned classes, blocked cells, limits) and the issues found on the way */
import { unprocessable } from "../../../../common/http/errors.js";
import { WEEKDAY_NAMES } from "../../shared/constants/academic.constants.js";
import { DEFAULT_TIME_LIMIT_MS } from "../constants/scheduling.constants.js";
import { personName, sectionName } from "../utils/planText.util.js";
import { newSeed } from "../utils/random.util.js";
import { plural } from "../../../../common/utils/format.util.js";

/* The most specific subject rule for a section: sectionIds over classIds over general */
const ruleFor = (rules, section, subjectId) => {
  const matching = rules.filter(
    r =>
      r.subjectId === subjectId &&
      (!r.sectionIds || r.sectionIds.includes(section.id)) &&
      (!r.classIds || r.classIds.includes(section.classId))
  );
  return (
    matching.sort((a, b) => (b.sectionIds ? 2 : b.classIds ? 1 : 0) - (a.sectionIds ? 2 : a.classIds ? 1 : 0))[0] ?? {}
  );
};

/* Request + school data -> solver input, the issues found on the way, and name lookups */
export const buildInput = (data, request) => {
  const { sections, inScope, teaching, days, sectionSubjects, assignments, slots } = data;
  const names = {
    section: new Map(data.allSections.map(s => [s.id, sectionName(s)])),
    subject: new Map(data.subjects.map(s => [s.id, s.subjectName])),
    teacher: new Map(data.teachers.map(t => [t.id, personName(t)]))
  };
  const activeTeachers = new Set(data.teachers.map(t => t.id));
  const sectionById = new Map(sections.map(s => [s.id, s]));
  const periodByNumber = new Map(teaching.map(p => [p.periodNumber, p]));
  const issues = [];
  const issue = (severity, code, message, refs = {}) => issues.push({ severity, code, message, ...refs });

  /* rules must name teachers and subjects of the school */
  request.teachers.forEach((rule, i) => {
    if (!activeTeachers.has(rule.teacherId))
      throw unprocessable(`teachers[${i}].teacherId does not refer to an active teacher`);
  });
  request.subjects.forEach((rule, i) => {
    if (!names.subject.has(rule.subjectId))
      throw unprocessable(`subjects[${i}].subjectId does not refer to an existing subject`);
  });

  const teacherOf = new Map(assignments.map(a => [`${a.sectionId}|${a.subjectId}`, a.teacherId]));
  const scopeSlots = slots.filter(s => inScope.has(s.sectionId));
  const outsideSlots = slots.filter(s => !inScope.has(s.sectionId));
  const fill = request.mode === "FILL";

  /* kept lessons (FILL) and pinned classes stay where they are */
  const fixed = [];
  const taken = new Set();
  if (fill) {
    for (const slot of scopeSlots) {
      fixed.push({
        sectionId: slot.sectionId,
        subjectId: slot.subjectId,
        teacherId: slot.teacherId,
        weekday: slot.weekday,
        periodId: slot.periodId,
        room: slot.room
      });
      taken.add(`${slot.sectionId}|${slot.weekday}|${slot.periodId}`);
    }
  }
  const pins = [];
  request.pinned.forEach((pin, i) => {
    const section = sectionById.get(pin.sectionId);
    const period = periodByNumber.get(pin.periodNumber);
    const where = `pinned[${i}]`;
    if (!section) throw unprocessable(`${where}.sectionId is not one of the sections being planned`);
    if (!period) throw unprocessable(`${where}.periodNumber is not a teaching period of the bell schedule`);
    if (!days.includes(pin.weekday)) throw unprocessable(`${where}: ${WEEKDAY_NAMES[pin.weekday]} is a weekly off day`);
    if (!sectionSubjects.some(s => s.sectionId === pin.sectionId && s.subjectId === pin.subjectId)) {
      throw unprocessable(
        `${where}: ${names.subject.get(pin.subjectId) ?? "the subject"} is not taught in ${sectionName(section)}`
      );
    }
    const teacherId = teacherOf.get(`${pin.sectionId}|${pin.subjectId}`);
    if (!teacherId || !activeTeachers.has(teacherId))
      throw unprocessable(`${where}: no teacher is assigned to the subject in ${sectionName(section)}`);
    const cell = `${pin.sectionId}|${pin.weekday}|${period.id}`;
    if (taken.has(cell))
      throw unprocessable(
        `${where}: ${sectionName(section)} already has a class on ${WEEKDAY_NAMES[pin.weekday]} period ${pin.periodNumber}`
      );
    taken.add(cell);
    const subjectRule = ruleFor(request.subjects, section, pin.subjectId);
    const slot = {
      sectionId: pin.sectionId,
      subjectId: pin.subjectId,
      teacherId,
      weekday: pin.weekday,
      periodId: period.id,
      room: subjectRule.room ?? null
    };
    fixed.push(slot);
    pins.push(slot);
  });

  /* Days a class can be held at all: not a day the teacher is away or the section closed
     (the default daily limit spreads the classes over these) */
  const wholeDay = numbers => !numbers || teaching.every(p => numbers.includes(p.periodNumber));
  const awayDays = new Map();
  for (const rule of request.teachers) {
    awayDays.set(
      rule.teacherId,
      new Set((rule.unavailable ?? []).filter(off => wholeDay(off.periodNumbers)).map(off => off.weekday))
    );
  }
  const closedDays = section =>
    new Set(
      request.closedPeriods
        .filter(
          c =>
            (!c.sectionIds || c.sectionIds.includes(section.id)) &&
            (!c.classIds || c.classIds.includes(section.classId))
        )
        .filter(c => wholeDay(c.periodNumbers))
        .map(c => c.weekday)
    );
  const openDays = (section, teacherId) => {
    const closed = closedDays(section);
    const away = awayDays.get(teacherId) ?? new Set();
    return Math.max(1, days.filter(day => !closed.has(day) && !away.has(day)).length);
  };

  /* lessons: each section subject's classes a week, less what is kept or pinned */
  const lessons = [];
  for (const ss of sectionSubjects) {
    const section = sectionById.get(ss.sectionId);
    const label = `${names.subject.get(ss.subjectId) ?? "A subject"} in ${sectionName(section)}`;
    const refs = { sectionId: ss.sectionId, subjectId: ss.subjectId };
    if (!ss.weeklyNoOfClasses) {
      issue("WARNING", "NO_WEEKLY_CLASSES", `${label} has no classes a week set, so it is left out`, refs);
      continue;
    }
    const already = fixed.filter(f => f.sectionId === ss.sectionId && f.subjectId === ss.subjectId).length;
    const perWeek = ss.weeklyNoOfClasses - already;
    if (perWeek < 0) {
      issue(
        "WARNING",
        "MORE_THAN_WEEKLY",
        `${label} already has ${plural(already, "class", "classes")}, more than its ${ss.weeklyNoOfClasses} a week`,
        refs
      );
    }
    if (perWeek <= 0) continue;
    const teacherId = teacherOf.get(`${ss.sectionId}|${ss.subjectId}`);
    if (!teacherId || !activeTeachers.has(teacherId)) {
      issue(
        "ERROR",
        "NO_TEACHER",
        `${label} has no ${teacherId ? "active " : ""}teacher assigned, so its ${plural(perWeek, "class", "classes")} cannot be placed`,
        { ...refs, needed: perWeek }
      );
      continue;
    }
    const rule = ruleFor(request.subjects, section, ss.subjectId);
    const doubles = Math.min(rule.doublePeriods ?? 0, Math.floor(perWeek / 2));
    let maxPerDay =
      rule.maxPerDay ?? Math.max(Math.ceil(ss.weeklyNoOfClasses / openDays(section, teacherId)), doubles ? 2 : 1);
    if (doubles && maxPerDay < 2) {
      issue(
        "WARNING",
        "DAILY_LIMIT_RAISED",
        `${label}: a double needs two periods in a day, so its daily limit is 2`,
        refs
      );
      maxPerDay = 2;
    }
    lessons.push({
      sectionId: ss.sectionId,
      subjectId: ss.subjectId,
      teacherId,
      perWeek,
      doubles,
      maxPerDay,
      preferredPeriods: rule.preferredPeriods,
      avoidPeriods: rule.avoidPeriods,
      room: rule.room ?? null
    });
  }

  /* what other sections' lessons, teacher rules and closed periods take away */
  const blocked = [];
  for (const slot of outsideSlots) {
    blocked.push({
      kind: "TEACHER",
      id: slot.teacherId,
      weekday: slot.weekday,
      periodId: slot.periodId,
      reason: "LESSON"
    });
    if (slot.room)
      blocked.push({ kind: "ROOM", id: slot.room, weekday: slot.weekday, periodId: slot.periodId, reason: "LESSON" });
  }
  const periodsOf = numbers => (numbers ? numbers.map(n => periodByNumber.get(n)).filter(Boolean) : teaching);
  for (const rule of request.teachers) {
    for (const off of rule.unavailable ?? []) {
      for (const period of periodsOf(off.periodNumbers)) {
        blocked.push({
          kind: "TEACHER",
          id: rule.teacherId,
          weekday: off.weekday,
          periodId: period.id,
          reason: "UNAVAILABLE"
        });
      }
    }
  }
  for (const closed of request.closedPeriods) {
    for (const section of sections) {
      if (closed.sectionIds && !closed.sectionIds.includes(section.id)) continue;
      if (closed.classIds && !closed.classIds.includes(section.classId)) continue;
      for (const period of periodsOf(closed.periodNumbers)) {
        blocked.push({
          kind: "SECTION",
          id: section.id,
          weekday: closed.weekday,
          periodId: period.id,
          reason: "CLOSED"
        });
      }
    }
  }

  const teacherLimits = Object.fromEntries(
    request.teachers.map(t => [t.teacherId, { maxPerDay: t.maxPerDay, maxConsecutive: t.maxConsecutive }])
  );

  return {
    names,
    issues,
    pins,
    removed: fill ? [] : scopeSlots,
    kept: fill ? scopeSlots : [],
    input: {
      days,
      periods: data.periods.map(p => ({ id: p.id, periodNumber: p.periodNumber, name: p.name, isBreak: p.isBreak })),
      lessons,
      fixed,
      blocked,
      teacherLimits,
      defaults: { teacherMaxPerDay: request.teacherMaxPerDay, teacherMaxConsecutive: request.teacherMaxConsecutive },
      weights: request.weights,
      seed: request.seed ?? newSeed(),
      attempts: request.attempts,
      timeLimitMs: request.timeLimitMs ?? DEFAULT_TIME_LIMIT_MS
    }
  };
};
