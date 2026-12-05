/* Enrollment reads and checks for other submodules: admission age, rosters, a student's enrollments */
import { eq, inArray } from "drizzle-orm";
import { invalidField } from "../../../../common/http/errors.js";
import { studentEnrollments as enrollments } from "../models/enrollment.schema.js";
import { enrollmentRepository } from "../repositories/enrollment.repository.js";
import { enrollmentPolicyRepository } from "../repositories/enrollmentPolicy.repository.js";
import { MIN_STUDENT_AGE, USUAL_AGE, ageOn } from "./enrollmentRules.service.js";

export const enrollmentLookupService = {
  /* For other submodules */

  /* Admission (AUD-059): a student is at least 2 at the start of the year, and of the class's
     usual age give or take the school's ageToleranceYears (enrollment policy; null: no rule).
     `field`: where the date of birth sits in the request (reported there). */
  assertAgeFits: async (ctx, { dob, placement, field = "dob" }) => {
    if (!dob) return;
    const { academicYear, section } = placement;
    const on = academicYear.startDate;
    const age = ageOn(dob, on);
    if (age < MIN_STUDENT_AGE) {
      throw invalidField(
        field,
        `makes the student ${age < 0 ? "not yet born" : `${age}`} on ${on}, when ${academicYear.yearName} starts: a student is at least ${MIN_STUDENT_AGE}`
      );
    }
    const usual = USUAL_AGE[section.class?.level];
    if (usual === undefined) return;
    const { ageToleranceYears: slack } = await enrollmentPolicyRepository.ensure(ctx.tenantId);
    if (slack === null || slack === undefined || Math.abs(age - usual) <= slack) return;
    throw invalidField(
      field,
      `makes the student ${age} on ${on}, when ${academicYear.yearName} starts; ${section.class.className} takes students aged ${usual - slack} to ${usual + slack} (the school's admission age rule). Check the date of birth, or the class.`
    );
  },

  /* Students currently in a section (status ACTIVE), by roll number */
  findRoster: (ctx, sectionId, { includeLeft = false } = {}) =>
    enrollmentRepository.findMany(ctx.tenantId, {
      conditions: [eq(enrollments.sectionId, sectionId), !includeLeft && eq(enrollments.status, "ACTIVE")].filter(
        Boolean
      ),
      with: {
        student: {
          columns: { id: true, studentCode: true, admissionNumber: true, userId: true },
          with: { user: { columns: { firstName: true, lastName: true } } }
        }
      }
    }),

  /* The rosters of many sections in one query: Map(sectionId -> enrollments), each in
     findRoster's order (roll number; sections without students are left out) */
  findRosters: async (ctx, sectionIds, { includeLeft = false } = {}) => {
    if (!sectionIds.length) return new Map();
    const rows = await enrollmentRepository.findMany(ctx.tenantId, {
      conditions: [inArray(enrollments.sectionId, sectionIds), !includeLeft && eq(enrollments.status, "ACTIVE")].filter(
        Boolean
      ),
      with: {
        student: {
          columns: { id: true, studentCode: true, admissionNumber: true, userId: true },
          with: { user: { columns: { firstName: true, lastName: true } } }
        }
      }
    });
    return Map.groupBy(rows, enrollment => enrollment.sectionId);
  },

  /* Sections of a year with at least one student currently in them */
  sectionIdsWithStudents: async (ctx, academicYearId) =>
    new Set(
      (
        await enrollmentRepository.findMany(ctx.tenantId, {
          conditions: [eq(enrollments.academicYearId, academicYearId), eq(enrollments.status, "ACTIVE")]
        })
      ).map(enrollment => enrollment.sectionId)
    ),

  /* A student's enrollment in a year (any status), or null */
  findForStudent: (ctx, studentId, academicYearId) =>
    enrollmentRepository.findOne(ctx.tenantId, [
      eq(enrollments.studentId, studentId),
      eq(enrollments.academicYearId, academicYearId)
    ]),

  /* Every enrollment of a student, newest year first */
  findAllForStudent: (ctx, studentId) =>
    enrollmentRepository.findMany(ctx.tenantId, {
      conditions: [eq(enrollments.studentId, studentId)],
      with: { section: { columns: { id: true, sectionName: true, academicYearId: true, classId: true } } }
    }),

  /* activeOnly: the student must still be in the section (not LEFT) */
  isStudentInSection: (ctx, studentId, sectionId, academicYearId, { activeOnly = false } = {}) =>
    enrollmentRepository.exists(
      ctx.tenantId,
      [
        eq(enrollments.studentId, studentId),
        eq(enrollments.sectionId, sectionId),
        eq(enrollments.academicYearId, academicYearId),
        activeOnly && eq(enrollments.status, "ACTIVE")
      ].filter(Boolean)
    )
};
