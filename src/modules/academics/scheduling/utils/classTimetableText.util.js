/* Class timetable planner: the small naming helpers its pieces share */

export const sectionName = section => `${section.class?.className ?? "Class"}-${section.sectionName}`;
export const personName = teacher =>
  `${teacher.user?.firstName ?? ""} ${teacher.user?.lastName ?? ""}`.trim() || teacher.employeeCode;
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
