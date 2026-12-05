import { WEEKDAY_NAMES } from "../../shared/constants/academic.constants.js";
import { CLASS_REASONS } from "../solvers/classTimetable.solver.js";
import { fingerprint, gather } from "./classTimetableData.service.js";
import { buildInput } from "./classTimetableInput.service.js";
import { describeSolverIssue, describeUnplaced } from "./classTimetableReport.service.js";
import { solverRunner } from "./solverRunner.service.js";
import { plural } from "../../../../common/utils/format.util.js";

/* Class timetables: reads what the solver needs from the school's records (sections, their
   subjects and classes a week, teacher assignments, the bell schedule, the timetable so far),
   turns the request's rules into solver input, and words the solver's findings for people. */

export const classTimetablePlanner = {
  REASONS: CLASS_REASONS,

  /* What the solver would work with, and the problems visible before solving */
  inputs: async (ctx, academicYear, request) => {
    const data = await gather(ctx, academicYear, request);
    const built = buildInput(data, request);
    const { names, input } = built;
    const cellsPerWeek = input.days.length * data.teaching.length;
    const demand = new Map();
    for (const lesson of input.lessons)
      demand.set(lesson.sectionId, (demand.get(lesson.sectionId) ?? 0) + lesson.perWeek);
    for (const slot of input.fixed) demand.set(slot.sectionId, (demand.get(slot.sectionId) ?? 0) + 1);
    const teacherLoad = new Map();
    for (const lesson of input.lessons)
      teacherLoad.set(lesson.teacherId, (teacherLoad.get(lesson.teacherId) ?? 0) + lesson.perWeek);
    for (const slot of input.fixed) teacherLoad.set(slot.teacherId, (teacherLoad.get(slot.teacherId) ?? 0) + 1);
    for (const slot of data.slots.filter(s => !data.inScope.has(s.sectionId))) {
      teacherLoad.set(slot.teacherId, (teacherLoad.get(slot.teacherId) ?? 0) + 1);
    }
    return {
      academicYearId: academicYear.id,
      mode: request.mode,
      week: {
        days: input.days.map(weekday => ({ weekday, name: WEEKDAY_NAMES[weekday] })),
        periods: data.periods.map(p => ({
          id: p.id,
          periodNumber: p.periodNumber,
          name: p.name,
          startTime: p.startTime,
          endTime: p.endTime,
          isBreak: p.isBreak
        })),
        teachingPeriodsPerWeek: cellsPerWeek
      },
      sections: data.sections.map(section => ({
        id: section.id,
        name: names.section.get(section.id),
        classId: section.classId,
        periodsNeeded: demand.get(section.id) ?? 0,
        periodsAvailable: cellsPerWeek,
        subjects: data.sectionSubjects
          .filter(ss => ss.sectionId === section.id)
          .map(ss => {
            const lesson = input.lessons.find(l => l.sectionId === section.id && l.subjectId === ss.subjectId);
            const teacherId =
              data.assignments.find(a => a.sectionId === section.id && a.subjectId === ss.subjectId)?.teacherId ?? null;
            return {
              subjectId: ss.subjectId,
              subjectName: names.subject.get(ss.subjectId) ?? null,
              weeklyClasses: ss.weeklyNoOfClasses ?? null,
              toPlace: lesson?.perWeek ?? 0,
              doubles: lesson?.doubles ?? 0,
              teacherId,
              teacherName: names.teacher.get(teacherId) ?? null
            };
          })
      })),
      teachers: [...teacherLoad.entries()]
        .map(([teacherId, periods]) => ({
          teacherId,
          name: names.teacher.get(teacherId) ?? null,
          periodsPerWeek: periods,
          periodsAvailable: cellsPerWeek
        }))
        .sort((a, b) => b.periodsPerWeek - a.periodsPerWeek),
      issues: built.issues
    };
  },

  /* Solve: -> { request, result, report, fingerprint, summary, seed } for a draft run */
  plan: async (ctx, academicYear, request, { signal } = {}) => {
    const data = await gather(ctx, academicYear, request);
    const built = buildInput(data, request);
    const { names, input } = built;
    /* In a worker thread: the event loop stays free for every other request (AUD-007) */
    const solved = await solverRunner.solve("CLASS", input, { signal });

    const placements = [...solved.placements, ...built.pins.map(pin => ({ ...pin, double: false, pinned: true }))];
    const issues = [...built.issues, ...solved.issues.map(found => describeSolverIssue(found, names, input.days))];
    const unplaced = solved.unplaced.map(entry => describeUnplaced(entry, names));
    const noTeacher = built.issues.filter(i => i.code === "NO_TEACHER").reduce((n, i) => n + i.needed, 0);
    const required = solved.score.requiredPeriods + built.pins.length + noTeacher;
    const placed = solved.score.placedPeriods + built.pins.length;
    const complete = placed === required;

    const report = {
      issues,
      unplaced,
      score: { ...solved.score, requiredPeriods: required, placedPeriods: placed, complete },
      stats: solved.stats,
      changes: { add: placements.length, remove: built.removed.length, keep: built.kept.length },
      scope: { sections: data.sections.length, days: input.days, teachingPeriods: data.teaching.length }
    };
    const summary = `${plural(data.sections.length, "section")} · ${placed} of ${required} periods placed${complete ? "" : ` · ${required - placed} left`}`;
    return {
      seed: input.seed,
      request,
      result: {
        placements,
        sectionIds: data.sections.map(s => s.id),
        removeSlotIds: built.removed.map(s => s.id),
        keepSlotIds: built.kept.map(s => s.id)
      },
      report,
      fingerprint: fingerprint(data, request),
      summary
    };
  },

  /* The fingerprint of the request's inputs as they are now (applying compares it) */
  currentFingerprint: async (ctx, academicYear, request) =>
    fingerprint(await gather(ctx, academicYear, request), request)
};
