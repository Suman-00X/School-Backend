/* Class timetable planner: reads what the solver needs from the school's records, and the
   fingerprint of those inputs that applying a draft checks again */
import { unprocessable } from "../../../../common/http/errors.js";
import { teacherService } from "../../../users/teachers/index.js";
import { sectionService } from "../../sections/index.js";
import { sectionSubjectService } from "../../section-subjects/index.js";
import { subjectService } from "../../subjects/index.js";
import { teacherAssignmentService } from "../../teacher-assignments/index.js";
import { periodService, timetableService } from "../../timetable/index.js";
import { fingerprintOf } from "../utils/fingerprint.util.js";

/* ISO weekdays the school is open every week (academic year's weekly off days: 0 = Sunday) */
const schoolDays = academicYear =>
  [1, 2, 3, 4, 5, 6, 7].filter(weekday => !academicYear.weeklyOffDays.includes(weekday % 7));

/* Everything the solver and the people reading its result need, for one request */
export const gather = async (ctx, academicYear, request) => {
  const allSections = await sectionService.findAllInYear(ctx, academicYear.id);
  if (!allSections.length)
    throw unprocessable("This academic year has no sections yet. Add classes and sections first.");
  let sections = allSections;
  if (request.sectionIds?.length) {
    const wanted = new Set(request.sectionIds);
    sections = allSections.filter(s => wanted.has(s.id));
    if (sections.length !== wanted.size)
      throw unprocessable("sectionIds refers to a section that is not in this academic year");
  }
  sections.sort(
    (a, b) => (a.class?.classOrder ?? 0) - (b.class?.classOrder ?? 0) || a.sectionName.localeCompare(b.sectionName)
  );
  const inScope = new Set(sections.map(s => s.id));

  const periods = (await periodService.findAllInYear(ctx, academicYear.id)).sort((a, b) =>
    a.startTime.localeCompare(b.startTime)
  );
  const teaching = periods.filter(p => !p.isBreak);
  if (!teaching.length) throw unprocessable("This academic year has no bell schedule yet. Add its periods first.");
  const days = schoolDays(academicYear);
  if (!days.length)
    throw unprocessable("This academic year has no school days in the week (every day is a weekly off day)");

  const [sectionSubjects, assignments, slots] = await Promise.all([
    sectionSubjectService.findForSections(ctx, [...inScope]),
    teacherAssignmentService.findInYear(ctx, academicYear.id),
    timetableService.lessonsInYear(ctx, academicYear.id)
  ]);

  const teacherIds = new Set([
    ...assignments.map(a => a.teacherId),
    ...slots.map(s => s.teacherId),
    ...request.teachers.map(t => t.teacherId)
  ]);
  const subjectIds = new Set([
    ...sectionSubjects.map(s => s.subjectId),
    ...request.subjects.map(r => r.subjectId),
    ...request.pinned.map(p => p.subjectId)
  ]);
  const [teachers, subjects] = await Promise.all([
    teacherService.findActiveByIds(ctx, [...teacherIds]),
    subjectService.findManyByIds(ctx, [...subjectIds])
  ]);

  return {
    academicYear,
    sections,
    allSections,
    inScope,
    periods,
    teaching,
    days,
    sectionSubjects,
    assignments,
    slots,
    teachers,
    subjects
  };
};

/* The parts applying checks again: if any changed, the draft no longer fits the school */
export const fingerprint = (data, request) =>
  fingerprintOf({
    scope: [...data.inScope],
    periods: data.periods.map(p => [p.id, p.startTime, p.endTime, p.isBreak]),
    days: data.days,
    subjects: data.sectionSubjects.map(s => [s.sectionId, s.subjectId, s.weeklyNoOfClasses]),
    teachers: data.assignments.map(a => [a.sectionId, a.subjectId, a.teacherId]).concat(data.teachers.map(t => [t.id])),
    timetable: data.slots.map(s => [s.id, s.sectionId, s.weekday, s.periodId, s.subjectId, s.teacherId, s.room]),
    request: [request.mode]
  });
