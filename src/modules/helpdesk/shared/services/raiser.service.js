import { ROLES } from "../../../../common/auth/roles.js";
import { parentService } from "../../../users/parents/index.js";
import { studentParentService, studentService } from "../../../users/students/index.js";
import { teachingScope } from "../../../academics/teacher-assignments/index.js";
import { studentPickerQueries } from "../repositories/studentPicker.queries.js";

/* Who is raising a ticket: their group (which categories they may use) and the students a
   ticket of theirs may be about */
export const raiserService = {
  /* PARENT, STUDENT, TEACHER; every other role is STAFF */
  groupOf: role => ([ROLES.PARENT, ROLES.STUDENT, ROLES.TEACHER].includes(role) ? role : "STAFF"),

  /* A student: themselves. A parent: the children linked to them. Others: null (any student). */
  ownStudentIds: async ctx => {
    if (ctx.role === ROLES.STUDENT) {
      const student = await studentService.findByUserId(ctx, ctx.userId);
      return student ? [student.id] : [];
    }
    if (ctx.role === ROLES.PARENT) {
      const parent = await parentService.findByUserId(ctx, ctx.userId);
      return parent ? (await studentParentService.childrenOf(ctx, parent.id)).map(link => link.studentId) : [];
    }
    return null;
  },

  /* Staff raising about a student (D-89): a teacher, the students of the sections they teach;
     every other employee, any student enrolled this year */
  pickableStudents: async (ctx, { q, studentId, limit = 20 }) => {
    const sectionIds = await teachingScope.sectionIds(ctx);
    const rows = await studentPickerQueries.find(ctx.tenantId, { q, studentId, sectionIds, limit });
    return rows.map(({ className, sectionName, ...student }) => ({
      ...student,
      section: `${className}-${sectionName}`
    }));
  }
};
