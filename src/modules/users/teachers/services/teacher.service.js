import { and, eq, inArray } from "drizzle-orm";
import { ROLES } from "../../../../common/auth/roles.js";
import { db } from "../../../../common/database/postgres.js";
import { users } from "../../accounts/models/user.schema.js";
import { USER_SUMMARY_COLUMNS } from "../../shared/constants/user.constants.js";
import { createProfileService } from "../../shared/services/profileService.factory.js";
import { nextTeacherCode } from "../../shared/utils/codes.util.js";
import { teachers } from "../models/teacher.schema.js";
import { teacherRepository } from "../repositories/teacher.repository.js";
import { personNameSort } from "../../shared/utils/sort.util.js";
import { lowerOf } from "../../../../common/database/sorting.js";

const base = createProfileService({
  repository: teacherRepository,
  entity: "Teacher",
  codeField: "employeeCode",
  nextCode: (ctx, profile, options) => nextTeacherCode(ctx.tenantId, profile.joiningDate, options),
  sorts: {
    name: personNameSort(teachers.userId),
    employeeCode: lowerOf(teachers.employeeCode),
    qualification: lowerOf(teachers.qualification),
    joiningDate: teachers.joiningDate,
    createdAt: teachers.createdAt
  }
});

/* A teacher whose account changed to a staff role keeps the profile (the history it carries)
   but is no longer a teacher (AR-C2A-3): lists and the "active teachers" helpers leave them out */
const stillTeacher = teacher => teacher.user?.isActive && teacher.user.role === ROLES.TEACHER;

export const teacherService = {
  ...base,

  list: (ctx, query) =>
    base.list(ctx, query, [
      inArray(
        teachers.userId,
        db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.tenantId, ctx.tenantId), eq(users.role, ROLES.TEACHER)))
      )
    ]),

  /* options: { code } an employee code kept by an import (AUD-031) */
  create: (ctx, { user, profile }, options) =>
    base.createWithAccount(ctx, { role: ROLES.TEACHER, user, profile }, options),

  /* For other modules */
  exists: (ctx, teacherId) => teacherRepository.exists(ctx.tenantId, [eq(teachers.id, teacherId)]),

  /* Teacher profile of a user account (null for non-teachers) */
  findByUserId: (ctx, userId) => teacherRepository.findOne(ctx.tenantId, [eq(teachers.userId, userId)]),

  /* Every teacher whose account is still active, with their name */
  findAllActive: async ctx =>
    (
      await teacherRepository.findMany(ctx.tenantId, {
        with: { user: { columns: { ...USER_SUMMARY_COLUMNS, isActive: true } } }
      })
    ).filter(stillTeacher),

  /* Teachers whose accounts are still active, with their names (others are left out) */
  findActiveByIds: async (ctx, teacherIds) => {
    if (!teacherIds.length) return [];
    const rows = await teacherRepository.findMany(ctx.tenantId, {
      conditions: [inArray(teachers.id, teacherIds)],
      with: { user: { columns: { ...USER_SUMMARY_COLUMNS, isActive: true } } }
    });
    return rows.filter(stillTeacher);
  }
};
