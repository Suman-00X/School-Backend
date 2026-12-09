import { and, eq, inArray } from "drizzle-orm";
import { ROLES } from "../../../../common/auth/roles.js";
import { db, transaction } from "../../../../common/database/postgres.js";
import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { accountService } from "../../accounts/index.js";
import { parentService } from "../../parents/index.js";
import { studentService } from "../../students/index.js";
import { sectionService } from "../../../academics/sections/index.js";
import { admissionNumbers, enrollmentService } from "../../../academics/enrollments/index.js";
import { toUserSummary } from "../../shared/constants/user.constants.js";
import { nextAdmissionNumber, nextStudentCode } from "../../shared/utils/codes.util.js";
import { students } from "../../students/models/student.schema.js";
import { studentRepository } from "../../students/repositories/student.repository.js";
import { studentParentRepository } from "../../students/repositories/studentParent.repository.js";

/* Admission spans users and academics (the first enrollment), so it lives here and not in
   users/students: the student record service stays free of academics services, which read
   student records themselves (AR-CQB-3) */

/* The next admission number by the school's rule (enrollment policy): the admitting year's
   series (ADM26-0001), or the school's one continuous series (AUD-031). A number already
   held (imported, from before numbers were generated, soft-deleted students included) is
   skipped. */
const newAdmissionNumber = async (ctx, yearYY, dbc) => {
  for (;;) {
    const candidate =
      (await admissionNumbers.nextInSeries(ctx, { dbc })) ?? (await nextAdmissionNumber(ctx.tenantId, yearYY, { dbc }));
    const [held] = await dbc
      .select({ id: students.id })
      .from(students)
      .where(and(eq(students.tenantId, ctx.tenantId), eq(students.admissionNumber, candidate)))
      .limit(1);
    if (!held) return candidate;
  }
};

/* Students (soft-deleted ones too: the unique index covers them) holding any of these numbers */
const admissionNumbersHeld = (ctx, numbers, dbc = db) =>
  numbers.length
    ? dbc
        .select({ id: students.id, userId: students.userId, admissionNumber: students.admissionNumber })
        .from(students)
        .where(and(eq(students.tenantId, ctx.tenantId), inArray(students.admissionNumber, numbers)))
    : [];

/* Steps other modules add to an admission, run inside its transaction (privacy: the consents
   on the form). A step that throws rolls the admission back. */
const admissionSteps = [];
export const addAdmissionStep = step => {
  admissionSteps.push(step);
};

export const admissionService = {
  /* Admission: student account + profile, parents (new or existing) and
     their links, and the enrollment in a section, all in one transaction.
     The admission number (ADM26-0001, the admitting year's start year) and the student
     code are generated; the roll number is the next one in the section unless
     enrollment.rollNumber gives one. Only an import moving a school's records in may keep
     the student's old admission number (options.admissionNumber, AUD-031): forms never can.
     The form needs a parent or noGuardianReason (validator); an import may admit a student
     without parents (old records often have none) and link them later. */
  admit: async (
    ctx,
    { user, profile, parents, enrollment, consents, noGuardianReason },
    { source = "FORM", admissionNumber: kept } = {}
  ) => {
    /* Admitted with no parent or guardian (AUD-136; the form must say why): the reason goes on
       the student's record, and the audit trail shows the override was used */
    if (noGuardianReason && !parents.length) {
      profile = {
        ...profile,
        description: [profile.description, `No parent or guardian on record: ${noGuardianReason}`]
          .filter(Boolean)
          .join("\n")
      };
    }
    const placement = await sectionService.getPlacement(ctx, enrollment.academicYearId, enrollment.sectionId);
    await enrollmentService.assertAgeFits(ctx, { dob: user.dob, placement, field: "user.dob" });

    for (const [index, parent] of parents.entries()) {
      if (parent.parentId && !(await parentService.exists(ctx, parent.parentId))) {
        throw unprocessable(`parents[${index}].parentId does not refer to an existing parent`);
      }
    }

    await studentService.assertIdsFree(ctx, profile);

    return transaction(async tx => {
      const account = await accountService.createAccount(ctx, user, ROLES.STUDENT, { dbc: tx });
      const studentCode = await nextStudentCode(ctx.tenantId, placement, { dbc: tx });
      if (kept && (await admissionNumbersHeld(ctx, [kept], tx)).length) {
        throw conflict(`Admission number ${kept} is already held by another student`);
      }
      const admissionNumber = kept ?? (await newAdmissionNumber(ctx, placement.yearYY, tx));
      const student = await studentRepository.create(
        ctx.tenantId,
        { ...profile, userId: account.id, studentCode, admissionNumber },
        { dbc: tx }
      );

      const parentLinks = [];
      for (const parent of parents) {
        const parentId = parent.parentId ?? (await parentService.create(ctx, parent, { dbc: tx })).id;
        parentLinks.push(
          await studentParentRepository.create(
            ctx.tenantId,
            { studentId: student.id, parentId, relation: parent.relation, isPrimaryContact: parent.isPrimaryContact },
            { dbc: tx }
          )
        );
      }

      const studentEnrollment = await enrollmentService.enroll(
        ctx,
        {
          studentId: student.id,
          sectionId: enrollment.sectionId,
          rollNumber: enrollment.rollNumber,
          admissionType: enrollment.admissionType,
          capacityOverrideReason: enrollment.capacityOverrideReason
        },
        { dbc: tx, placement }
      );

      for (const step of admissionSteps) {
        await step(
          ctx,
          { studentId: student.id, parentIds: parentLinks.map(link => link.parentId), consents, source },
          { dbc: tx }
        );
      }

      return { ...student, user: toUserSummary(account), parents: parentLinks, enrollment: studentEnrollment };
    });
  }
};
