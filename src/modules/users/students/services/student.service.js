import { and, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { ROLES } from "../../../../common/auth/roles.js";
import { createCrudService } from "../../../../common/crud/crudService.js";
import { db, transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { accountService } from "../../accounts/index.js";
import { parentService } from "../../parents/index.js";
import { sectionService } from "../../../academics/sections/index.js";
import { admissionNumbers, enrollmentService } from "../../../academics/enrollments/index.js";
import { studentEnrollments } from "../../../academics/enrollments/models/enrollment.schema.js";
import { sections } from "../../../academics/sections/models/section.schema.js";
import { classes } from "../../../academics/classes/models/class.schema.js";
import { teachingScope } from "../../../academics/teacher-assignments/index.js";
import { users } from "../../accounts/models/user.schema.js";
import { USER_SUMMARY_COLUMNS, toUserSummary } from "../../shared/constants/user.constants.js";
import { nextAdmissionNumber, nextStudentCode } from "../../shared/utils/codes.util.js";
import { identifierDigest, openStudent } from "../../shared/utils/sensitiveFields.util.js";
import { students } from "../models/student.schema.js";
import { studentRepository } from "../repositories/student.repository.js";
import { studentParentRepository } from "../repositories/studentParent.repository.js";
import { studentFields } from "./studentFields.service.js";
import { personNameSort } from "../../shared/utils/sort.util.js";
import { viewConflict } from "../../shared/utils/fields.util.js";
import { lowerOf } from "../../../../common/database/sorting.js";

/* ?sort= fields (the validator lists the same) */
export const STUDENT_SORTS = {
  name: personNameSort(students.userId),
  admissionNumber: lowerOf(students.admissionNumber),
  studentCode: lowerOf(students.studentCode),
  admissionDate: students.admissionDate,
  createdAt: students.createdAt
};

const base = createCrudService(studentRepository, {
  entity: "Student",
  with: { user: { columns: USER_SUMMARY_COLUMNS } },
  sorts: STUDENT_SORTS
});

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

/* PEN and APAAR id are unique in a school; stored encrypted, so compared by digest */
const assertIdsFree = async (ctx, { pen, apaarId } = {}, exceptId) => {
  for (const [field, value, label] of [
    ["pen", pen, "PEN"],
    ["apaarId", apaarId, "APAAR id"]
  ]) {
    if (value === undefined || value === null) continue;
    const [digest, plain] =
      field === "pen" ? [students.penDigest, students.pen] : [students.apaarIdDigest, students.apaarId];
    /* Rows not yet encrypted by the backfill still hold the plain id */
    const taken = await studentRepository.exists(
      ctx.tenantId,
      [
        or(eq(digest, identifierDigest(field, value)), eq(plain, String(value))),
        exceptId && sql`${students.id} <> ${exceptId}`
      ].filter(Boolean)
    );
    if (taken) throw conflict(`Another student already has the ${label} ${value}`);
  }
};

/* Teachers only see students currently enrolled in sections they teach */
const scopeCondition = async ctx => {
  const sectionIds = await teachingScope.sectionIds(ctx);
  if (sectionIds === null) return undefined;
  if (!sectionIds.length) return sql`false`;
  return inArray(
    students.id,
    db
      .select({ id: studentEnrollments.studentId })
      .from(studentEnrollments)
      .where(
        and(
          eq(studentEnrollments.tenantId, ctx.tenantId),
          eq(studentEnrollments.isActive, true),
          eq(studentEnrollments.status, "ACTIVE"),
          inArray(studentEnrollments.sectionId, sectionIds)
        )
      )
  );
};

/* ?search=: part of the name (first, middle, last, or first and last), the admission number,
   student code, email or phone, or the roll number the student holds now (their ACTIVE
   enrollment, whichever year). Any case; LIKE wildcards in the input match literally.
   Email and phone are searched only for callers who may read them (else a search would
   tell whose number it is). */
const searchCondition = (tenantId, search, { contact }) => {
  const pattern = `%${search.replace(/[\\%_]/g, char => `\\${char}`)}%`;
  return or(
    ilike(students.admissionNumber, pattern),
    ilike(students.studentCode, pattern),
    inArray(
      students.userId,
      db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.tenantId, tenantId),
            or(
              ilike(sql`concat_ws(' ', ${users.firstName}, ${users.middleName}, ${users.lastName})`, pattern),
              ilike(sql`concat_ws(' ', ${users.firstName}, ${users.lastName})`, pattern),
              ...(contact ? [ilike(users.email, pattern), ilike(users.phone, pattern)] : [])
            )
          )
        )
    ),
    inArray(
      students.id,
      db
        .select({ id: studentEnrollments.studentId })
        .from(studentEnrollments)
        .where(
          and(
            eq(studentEnrollments.tenantId, tenantId),
            eq(studentEnrollments.isActive, true),
            eq(studentEnrollments.status, "ACTIVE"),
            ilike(studentEnrollments.rollNumber, pattern)
          )
        )
    )
  );
};

/* The record in a teacher's scope (404 outside it), every field */
const findInScope = async (ctx, studentId) => {
  const scope = await scopeCondition(ctx);
  const student = await studentRepository.findOne(ctx.tenantId, [eq(students.id, studentId), scope].filter(Boolean), {
    with: { user: { columns: USER_SUMMARY_COLUMNS } }
  });
  if (!student) throw notFound("Student");
  return student;
};

/* Steps other modules add to an admission, run inside its transaction (privacy: the consents
   on the form). A step that throws rolls the admission back. */
const admissionSteps = [];
export const addAdmissionStep = step => {
  admissionSteps.push(step);
};

/* Reads answer with the fields the caller may see (studentFields, AR-C2A-1) */
export const studentService = {
  list: async (ctx, { search, ...query }) => {
    const access = await studentFields.accessOf(ctx);
    const page = await base.list(
      ctx,
      query,
      [await scopeCondition(ctx), search && searchCondition(ctx.tenantId, search, access)].filter(Boolean)
    );
    /* A list never carries the sensitive fields, whoever asks: they are read one record at a
       time, and each such read is in the audit trail */
    return { ...page, rows: page.rows.map(row => studentFields.view(row, { ...access, sensitive: false })) };
  },

  getById: async (ctx, studentId) =>
    studentFields.view(await findInScope(ctx, studentId), await studentFields.accessOf(ctx)),

  /* For other users/* services: the student must be in the caller's scope (404 otherwise) */
  assertInScope: async (ctx, studentId) => {
    await findInScope(ctx, studentId);
  },

  /* For other modules that print an official document from the record (certificates): every
     field, in the caller's scope. The module's own permission decides who may do that. */
  getRecord: findInScope,

  /* options: { expectedVersion } (If-Match, AR-E1-1) */
  update: async (ctx, studentId, data, options) => {
    await assertIdsFree(ctx, data, studentId);
    const access = await studentFields.accessOf(ctx);
    const view = row => studentFields.view(row, access);
    return view(await viewConflict(base.update(ctx, studentId, data, options), view));
  },

  /* Admission: student account + profile, parents (new or existing) and
     their links, and the enrollment in a section, all in one transaction.
     The admission number (ADM26-0001, the admitting year's start year) and the student
     code are generated; the roll number is the next one in the section unless
     enrollment.rollNumber gives one. Only an import moving a school's records in may keep
     the student's old admission number (options.admissionNumber, AUD-031): forms never can. */
  admit: async (
    ctx,
    { user, profile, parents, enrollment, consents },
    { source = "FORM", admissionNumber: kept } = {}
  ) => {
    const placement = await sectionService.getPlacement(ctx, enrollment.academicYearId, enrollment.sectionId);
    await enrollmentService.assertAgeFits(ctx, { dob: user.dob, placement, field: "user.dob" });

    for (const [index, parent] of parents.entries()) {
      if (parent.parentId && !(await parentService.exists(ctx, parent.parentId))) {
        throw unprocessable(`parents[${index}].parentId does not refer to an existing parent`);
      }
    }

    await assertIdsFree(ctx, profile);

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
  },

  /* For other modules: a row read with raw SQL -> plain PEN, APAAR id, category, religion */
  openSensitive: openStudent,

  /* For sign-in (AUD-013): each student account's own setting and its current class's
     -> [{ userId, studentId, mode: CLASS|ALLOWED|NONE, classAllows: boolean|null }]
     (classAllows null: no current enrollment) */
  loginSettings: async (ctx, userIds) => {
    if (!userIds.length) return [];
    const rows = await db
      .select({
        userId: students.userId,
        studentId: students.id,
        mode: students.studentLogin,
        classAllows: classes.studentLogin
      })
      .from(students)
      .leftJoin(
        studentEnrollments,
        and(
          eq(studentEnrollments.studentId, students.id),
          eq(studentEnrollments.isActive, true),
          eq(studentEnrollments.status, "ACTIVE")
        )
      )
      .leftJoin(sections, eq(sections.id, studentEnrollments.sectionId))
      .leftJoin(classes, eq(classes.id, sections.classId))
      .where(and(eq(students.tenantId, ctx.tenantId), eq(students.isActive, true), inArray(students.userId, userIds)));
    /* A student enrolled twice (two years overlapping): any class that allows it counts */
    const byUser = new Map();
    for (const row of rows) {
      const seen = byUser.get(row.userId);
      if (!seen) byUser.set(row.userId, { ...row, classAllows: row.classAllows ?? null });
      else if (row.classAllows) seen.classAllows = true;
    }
    return [...byUser.values()];
  },

  /* For imports: who already holds these admission numbers
     -> [{ id, userId, admissionNumber, user: { firstName, lastName } }] */
  findByAdmissionNumbers: async (ctx, numbers) => {
    if (!numbers.length) return [];
    const rows = await db
      .select({
        id: students.id,
        userId: students.userId,
        admissionNumber: students.admissionNumber,
        firstName: users.firstName,
        lastName: users.lastName
      })
      .from(students)
      .innerJoin(users, eq(users.id, students.userId))
      .where(and(eq(students.tenantId, ctx.tenantId), inArray(students.admissionNumber, numbers)));
    return rows.map(({ firstName, lastName, ...row }) => ({ ...row, user: { firstName, lastName } }));
  },

  /* For other modules */
  exists: (ctx, studentId) => studentRepository.exists(ctx.tenantId, [eq(students.id, studentId)]),

  /* For other modules (the admin console): students on the school's roll (not removed) */
  countActive: ctx => studentRepository.count(ctx.tenantId),

  findByUserId: (ctx, userId) =>
    studentRepository.findOne(ctx.tenantId, [eq(students.userId, userId)], {
      with: { user: { columns: USER_SUMMARY_COLUMNS } }
    }),

  findManyByIds: (ctx, studentIds) =>
    studentIds.length
      ? studentRepository.findMany(ctx.tenantId, {
          conditions: [inArray(students.id, studentIds)],
          with: { user: { columns: USER_SUMMARY_COLUMNS } }
        })
      : []
};
