import { ROLES } from "../../../../common/auth/roles.js";
import { notFound } from "../../../../common/http/errors.js";
import { enrollmentService } from "../../../academics/enrollments/index.js";
import { readOnlyYear } from "../middlewares/currentYearOnly.middleware.js";
import { parentService } from "../../../users/parents/index.js";
import { studentParentService, studentService } from "../../../users/students/index.js";

/* Which students the signed-in person may see in the portal:
   a student sees themselves; a parent sees the children linked to them. */
export const studentAccess = {
  visibleStudentIds: async ctx => {
    if (ctx.visibleStudentIds) return ctx.visibleStudentIds;
    let ids = [];
    if (ctx.role === ROLES.STUDENT) {
      const student = await studentService.findByUserId(ctx, ctx.userId);
      ids = student ? [student.id] : [];
    } else if (ctx.role === ROLES.PARENT) {
      const parent = await parentService.findByUserId(ctx, ctx.userId);
      ids = parent ? (await studentParentService.childrenOf(ctx, parent.id)).map(link => link.studentId) : [];
    }
    ctx.visibleStudentIds = ids;
    return ids;
  },

  /* 404 rather than 403, so other students' ids are not confirmed to exist */
  assert: async (ctx, studentId) => {
    if (!(await studentAccess.visibleStudentIds(ctx)).includes(studentId)) throw notFound("Student");
  },

  /* Year-bound reads: ctx.academicYear is the year in X-Academic-Year-Id, else the current one.
     Another year is open only if the student was enrolled in it (any status), like the years
     /me/students lists for them. -> the student's enrollment in the year, or null (current year) */
  assertYear: async (ctx, studentId) => {
    await studentAccess.assert(ctx, studentId);
    const enrollment = await enrollmentService.findForStudent(ctx, studentId, ctx.academicYearId);
    if (!enrollment && !ctx.academicYear.isCurrent) throw notFound("Enrollment for this student in the academic year");
    return enrollment;
  },

  /* Families change things (sign the diary) only in the current year; other years are read-only */
  assertCurrentYear: async (ctx, studentId) => {
    await studentAccess.assert(ctx, studentId);
    if (!ctx.academicYear.isCurrent) throw readOnlyYear(ctx.academicYear);
  }
};
