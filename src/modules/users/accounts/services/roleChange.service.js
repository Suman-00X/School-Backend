import { and, eq, isNull, or, sql } from "drizzle-orm";
import { forgetAccountState } from "../../../../common/auth/accountState.js";
import { revokeUserTokens } from "../../../../common/auth/revocation.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";
import { db, transaction } from "../../../../common/database/postgres.js";
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { academicYears } from "../../../academics/academic-years/models/index.js";
import { sections } from "../../../academics/sections/models/index.js";
import { teacherAssignments } from "../../../academics/teacher-assignments/models/index.js";
import { staffMembers } from "../../staff/models/staffMember.schema.js";
import { staffMemberRepository } from "../../staff/repositories/staffMember.repository.js";
import { teachers } from "../../teachers/models/teacher.schema.js";
import { teacherRepository } from "../../teachers/repositories/teacher.repository.js";
import { nextStaffCode, nextTeacherCode } from "../../shared/utils/codes.util.js";
import { userRepository } from "../repositories/user.repository.js";
import { plural } from "../../../../common/utils/format.util.js";

/* Changing an employee's role (AR-C2A-3). ADMIN only (users.accounts.changeRole).
   - Among the staff roles (ADMIN, PRINCIPAL, ACCOUNTANT, STAFF, module managers) the staff
     profile stays as it is: only the role changes.
   - TEACHER -> a staff role: only once the teacher has no class, deputy or subject duties in a
     year that is not archived (hand them over first). The teacher profile is kept for the
     history it carries (marks, homework, timetables) and is no longer listed among teachers;
     a staff profile is created from its employment details, unless one exists.
   - A staff role -> TEACHER: a teacher profile is created from the staff profile's employment
     details (or an earlier one of theirs is used again); the staff profile stays (documents, HR).
   - Never to or from STUDENT or PARENT (their records are a different kind of person), never
     one's own role (so an administrator always remains).
   The account's live tokens end at once; its next sign-in carries the new role. */

const PROFILE_FIELDS = ["qualification", "joiningDate", "employmentType", "bloodGroup", "description"];
const FAMILY = [ROLES.STUDENT, ROLES.PARENT];
const isStaffRole = role => ROLE_GROUPS.STAFF_ROLES.includes(role);

const employment = profile =>
  Object.fromEntries(
    PROFILE_FIELDS.filter(key => profile?.[key] !== null && profile?.[key] !== undefined).map(key => [
      key,
      profile[key]
    ])
  );

/* Class teacher, deputy or subject teacher anywhere in a year that is not archived */
const teachingDuties = async (tenantId, teacherId) => {
  const openYear = and(eq(academicYears.tenantId, tenantId), isNull(academicYears.archivedAt));
  const [{ subjects }] = await db
    .select({ subjects: sql`count(*)`.mapWith(Number) })
    .from(teacherAssignments)
    .innerJoin(academicYears, eq(academicYears.id, teacherAssignments.academicYearId))
    .where(
      and(
        eq(teacherAssignments.tenantId, tenantId),
        eq(teacherAssignments.isActive, true),
        eq(teacherAssignments.teacherId, teacherId),
        openYear
      )
    );
  const [{ classes }] = await db
    .select({ classes: sql`count(*)`.mapWith(Number) })
    .from(sections)
    .innerJoin(academicYears, eq(academicYears.id, sections.academicYearId))
    .where(
      and(
        eq(sections.tenantId, tenantId),
        eq(sections.isActive, true),
        or(eq(sections.classTeacherId, teacherId), eq(sections.deputyClassTeacherId, teacherId)),
        openYear
      )
    );
  return { subjects, classes };
};

const profileOf = (repository, table, tenantId, userId, dbc) =>
  repository.findOne(tenantId, [eq(table.userId, userId)], { dbc });

export const roleChangeService = {
  /* -> { user, from, to, profile: "kept" | "staff profile created" | ... } */
  change: async (ctx, userId, role) => {
    if (userId === ctx.userId) throw unprocessable("You cannot change your own role");
    const user = await userRepository.findById(ctx.tenantId, userId);
    if (!user) throw notFound("User");
    const from = user.role;
    if (from === role) throw unprocessable(`This account is already ${role}`);
    if (FAMILY.includes(from) || FAMILY.includes(role)) {
      throw unprocessable("Students and parents keep their role; a role can change only between employee roles");
    }

    const change = await transaction(async tx => {
      let profile = "kept";
      if (from === ROLES.TEACHER) {
        const teacher = await profileOf(teacherRepository, teachers, ctx.tenantId, userId, tx);
        if (teacher) {
          const duties = await teachingDuties(ctx.tenantId, teacher.id);
          if (duties.subjects || duties.classes) {
            throw unprocessable(
              `Hand over this teacher's duties first: ${plural(duties.classes, "section")} as class teacher or deputy and ${plural(duties.subjects, "subject assignment")} in years that are not archived`
            );
          }
        }
        if (!(await profileOf(staffMemberRepository, staffMembers, ctx.tenantId, userId, tx))) {
          const details = employment(teacher);
          const employeeCode = await nextStaffCode(ctx.tenantId, details.joiningDate, { dbc: tx });
          await staffMemberRepository.create(ctx.tenantId, { ...details, userId, employeeCode }, { dbc: tx });
          profile = "staff profile created";
        }
      } else if (role === ROLES.TEACHER) {
        if (!(await profileOf(teacherRepository, teachers, ctx.tenantId, userId, tx))) {
          const details = employment(await profileOf(staffMemberRepository, staffMembers, ctx.tenantId, userId, tx));
          const employeeCode = await nextTeacherCode(ctx.tenantId, details.joiningDate, { dbc: tx });
          await teacherRepository.create(ctx.tenantId, { ...details, userId, employeeCode }, { dbc: tx });
          profile = "teacher profile created";
        }
      } else if (!isStaffRole(from) || !isStaffRole(role)) {
        throw unprocessable(`A ${from} account cannot become ${role}`);
      }
      const updated = await userRepository.update(ctx.tenantId, userId, { role }, { dbc: tx });
      return { user: updated, from, to: role, profile };
    });

    /* Signed-in devices stop working now; the next sign-in carries the new role */
    await revokeUserTokens(userId);
    /* ...and the per-request account check reads the new role, not a cached one */
    await forgetAccountState(ctx.tenantId, userId);
    return change;
  }
};
