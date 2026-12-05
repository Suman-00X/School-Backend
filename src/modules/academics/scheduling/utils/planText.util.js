import { fullName } from "../../../../common/utils/format.util.js";

/* Timetable planners: how sections and teachers are named in their findings */

export const sectionName = section => `${section.class?.className ?? "Class"}-${section.sectionName}`;
export const personName = teacher => fullName(teacher.user) || teacher.employeeCode;
