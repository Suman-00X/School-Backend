import { plural } from "../../../../common/utils/format.util.js";

/* Class timetable planner: the solver's findings (capacity issues, unplaced classes) in words */

const REASON_TEXT = {
  SECTION_FULL: "the section already has a class",
  SECTION_CLOSED: "the section has no classes then",
  TEACHER_BUSY: "the teacher is teaching another class",
  TEACHER_UNAVAILABLE: "the teacher is not available",
  ROOM_BUSY: "the room is in use",
  SUBJECT_DAILY_LIMIT: "the subject's daily limit is reached",
  TEACHER_DAILY_LIMIT: "the teacher's daily limit is reached",
  TEACHER_CONSECUTIVE_LIMIT: "the teacher would teach too many periods in a row",
  NO_ROOM_FOR_DOUBLE: "a double does not fit (no two periods in a row)"
};

/* The solver's capacity findings, in words */
export const describeSolverIssue = (found, names, days) => {
  const section = names.section.get(found.sectionId);
  const teacher = names.teacher.get(found.teacherId);
  const subject = names.subject.get(found.subjectId);
  const text = {
    SECTION_OVERLOADED: () => `${section} needs ${found.needed} periods a week but has only ${found.available} open`,
    TEACHER_OVERLOADED: () =>
      `${teacher} would teach ${found.needed} periods here${found.taughtOutsideScope ? ` (and ${found.taughtOutsideScope} in other sections)` : ""} but is free for only ${found.available}`,
    TEACHER_DAILY_LIMIT_TOO_LOW: () =>
      `${teacher} teaches ${found.needed} periods a week; the daily limit allows only ${found.available}`,
    ROOM_OVERLOADED: () =>
      `Room ${found.room} is needed for ${found.needed} periods a week but has only ${found.available}`,
    SUBJECT_DAILY_LIMIT_TOO_LOW: () =>
      `${subject} in ${section}: ${found.needed} classes a week do not fit in ${days.length} days at its daily limit (${found.available} at most)`,
    NO_DOUBLE_PERIODS: () => "Doubles need two periods in a row with no break between; the bell schedule has none"
  }[found.code];
  return { ...found, message: text ? text() : found.code };
};

/* The solver's unplaced classes, in words */
export const describeUnplaced = (entry, names) => {
  const reasons = Object.entries(entry.reasons)
    .sort((a, b) => b[1] - a[1])
    .map(([code, cells]) => ({ code, cells, text: REASON_TEXT[code] ?? code }));
  const label = `${names.subject.get(entry.subjectId) ?? "A subject"} in ${names.section.get(entry.sectionId)}`;
  const main = reasons[0] ? `: in most periods ${reasons[0].text}` : "";
  return {
    sectionId: entry.sectionId,
    subjectId: entry.subjectId,
    teacherId: entry.teacherId,
    sectionName: names.section.get(entry.sectionId),
    subjectName: names.subject.get(entry.subjectId) ?? null,
    teacherName: names.teacher.get(entry.teacherId) ?? null,
    missingPeriods: entry.missingPeriods,
    missingDoubles: entry.missingDoubles,
    reasons,
    message: `${label}: ${plural(entry.missingPeriods, "period")} not placed${main}`
  };
};
