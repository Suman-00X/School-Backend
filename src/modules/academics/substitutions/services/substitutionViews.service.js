/* How plans and lessons are shown: relations loaded with a plan, plan/lesson/duty views, closure
   texts and counts */
import { teacherName } from "./absence.service.js";

const person = {
  columns: { id: true, employeeCode: true },
  with: { user: { columns: { firstName: true, lastName: true } } }
};
export const planDetails = {
  substituteTeacher: person,
  absentTeacher: person,
  subject: { columns: { id: true, subjectName: true } },
  section: { columns: { id: true, sectionName: true }, with: { class: { columns: { className: true } } } },
  period: { columns: { id: true, periodNumber: true, name: true, startTime: true, endTime: true } },
  slot: { columns: { id: true, subjectId: true }, with: { subject: { columns: { id: true, subjectName: true } } } }
};

const CLOSURE_TEXT = { WEEKLY_OFF: "a weekly off day", OUTSIDE_ACADEMIC_YEAR: "in no academic year" };
export const closureText = closure => CLOSURE_TEXT[closure] ?? `a ${closure.toLowerCase().replaceAll("_", " ")}`;

export const sectionName = section => `${section?.class?.className ?? ""}-${section?.sectionName ?? ""}`;
export const teacherRef = teacher => (teacher ? { id: teacher.id, name: teacherName(teacher) } : null);
const periodRef = period => ({
  id: period.id,
  periodNumber: period.periodNumber,
  name: period.name,
  startTime: period.startTime,
  endTime: period.endTime
});
export const byPeriod = (a, b) => a.period.periodNumber - b.period.periodNumber;

const planView = plan =>
  plan && {
    id: plan.id,
    kind: plan.kind,
    substitute: teacherRef(plan.substituteTeacher),
    /* SUBSTITUTE: the subject they take when it is not the lesson's */
    subject: plan.subject ? { id: plan.subject.id, subjectName: plan.subject.subjectName } : null,
    activity: plan.activity,
    note: plan.note,
    assignedBy: plan.assignedBy,
    updatedAt: plan.updatedAt
  };

/* NEEDED: nobody planned it yet; once the period is over unplanned, it was a leisure period */
const statusOf = ({ plan, ended }) => plan?.kind ?? (ended ? "LEISURE" : "NEEDED");

/* One lesson that needs cover, as listed in the day's plan */
export const itemView = item => ({
  timetableSlotId: item.lesson.id,
  period: periodRef(item.lesson.period),
  section: { id: item.lesson.section.id, name: sectionName(item.lesson.section) },
  subject: { id: item.lesson.subject.id, subjectName: item.lesson.subject.subjectName },
  room: item.lesson.room,
  absentTeacher: teacherRef(item.lesson.teacher),
  ended: item.ended,
  status: statusOf(item),
  plan: planView(item.plan)
});

/* A stored plan with its lesson (a substitute's duty, or a plan no longer needed) */
export const dutyView = plan => ({
  ...planView(plan),
  date: plan.date,
  timetableSlotId: plan.timetableSlotId,
  section: { id: plan.section.id, name: sectionName(plan.section) },
  period: periodRef(plan.period),
  lessonSubject: plan.slot?.subject ?? null,
  absentTeacher: teacherRef(plan.absentTeacher)
});

const emptyCounts = () => ({ periods: 0, needed: 0, substitute: 0, activity: 0, leisure: 0, notNeeded: 0 });
const COUNT_KEYS = {
  NEEDED: "needed",
  SUBSTITUTE: "substitute",
  ACTIVITY: "activity",
  LEISURE: "leisure",
  NOT_NEEDED: "notNeeded"
};
export const countsOf = items => {
  const counts = emptyCounts();
  for (const item of items) {
    counts.periods++;
    counts[COUNT_KEYS[statusOf(item)]]++;
  }
  return counts;
};

export const countBy = (rows, key) => {
  const counts = new Map();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return counts;
};
