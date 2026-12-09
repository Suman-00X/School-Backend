import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { db } from "../../../../common/database/postgres.js";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { users } from "../../../users/accounts/models/index.js";
import { students } from "../../../users/students/models/index.js";
import { promotionBatches, studentEnrollments } from "../models/enrollment.schema.js";

const base = createRepository({
  table: studentEnrollments,
  queryKey: "studentEnrollments",
  orderBy: asc(studentEnrollments.rollNumber)
});

export const enrollmentRepository = {
  ...base,

  /* The sections of a year with at least one active enrollment: their ids only (O3: the
     missing-registers page read every enrollment row of the school to learn this) */
  sectionIdsWithActive: async (tenantId, academicYearId) =>
    (
      await db
        .selectDistinct({ sectionId: studentEnrollments.sectionId })
        .from(studentEnrollments)
        .where(
          scoped(
            studentEnrollments,
            tenantId,
            eq(studentEnrollments.academicYearId, academicYearId),
            eq(studentEnrollments.status, "ACTIVE")
          )
        )
    ).map(row => row.sectionId),

  /* Every row of some sections that holds a roll number (LEFT and removed rows too: the
     numbers are unique per section across all of them), with the names roll numbers are
     ordered by. `forUpdate` locks the rows for a renumbering. */
  findNumbered: (tenantId, sectionIds, { dbc, forUpdate = false }) => {
    const query = dbc
      .select({
        id: studentEnrollments.id,
        sectionId: studentEnrollments.sectionId,
        studentId: studentEnrollments.studentId,
        rollNumber: studentEnrollments.rollNumber,
        status: studentEnrollments.status,
        isActive: studentEnrollments.isActive,
        admissionNumber: students.admissionNumber,
        studentCode: students.studentCode,
        firstName: users.firstName,
        middleName: users.middleName,
        lastName: users.lastName
      })
      .from(studentEnrollments)
      .innerJoin(students, eq(students.id, studentEnrollments.studentId))
      .innerJoin(users, eq(users.id, students.userId))
      .where(and(eq(studentEnrollments.tenantId, tenantId), inArray(studentEnrollments.sectionId, sectionIds)))
      .orderBy(asc(studentEnrollments.rollNumber));
    return forUpdate ? query.for("update", { of: studentEnrollments }) : query;
  },

  /* The row holding a roll number in a section, or null. Any row counts, removed ones too, as
     the (section, roll number) index covers them all; exceptId leaves out the row being changed. */
  findRollNumberHolder: async (tenantId, sectionId, rollNumber, { dbc = db, exceptId } = {}) => {
    const [row] = await dbc
      .select({
        id: studentEnrollments.id,
        studentId: studentEnrollments.studentId,
        isActive: studentEnrollments.isActive,
        firstName: users.firstName,
        lastName: users.lastName
      })
      .from(studentEnrollments)
      .innerJoin(students, eq(students.id, studentEnrollments.studentId))
      .innerJoin(users, eq(users.id, students.userId))
      .where(
        and(
          eq(studentEnrollments.tenantId, tenantId),
          eq(studentEnrollments.sectionId, sectionId),
          eq(studentEnrollments.rollNumber, rollNumber),
          exceptId && ne(studentEnrollments.id, exceptId)
        )
      )
      .limit(1);
    return row ?? null;
  },

  /* Give rows new roll numbers ([{ id, rollNumber }]). Two steps, so that numbers can swap
     between rows without meeting the (section, roll number) unique index half-way. */
  setRollNumbers: async (tenantId, changes, { dbc }) => {
    if (!changes.length) return;
    const ids = changes.map(change => change.id);
    await dbc
      .update(studentEnrollments)
      .set({ rollNumber: sql`'~' || ${studentEnrollments.id}::text`, updatedAt: new Date() })
      .where(and(eq(studentEnrollments.tenantId, tenantId), inArray(studentEnrollments.id, ids)));
    const values = sql.join(
      changes.map(change => sql`(${change.id}::uuid, ${change.rollNumber}::text)`),
      sql`, `
    );
    await dbc.execute(sql`
      UPDATE student_enrollments AS e SET roll_number = v.roll_number
      FROM (VALUES ${values}) AS v(id, roll_number)
      WHERE e.id = v.id AND e.tenant_id = ${tenantId}`);
  }
};

describeDuplicates({
  /* A race the service's own check (which names the section) did not see */
  student_enrollments_section_roll_uq: ({ rollNumber }) => `Roll number ${rollNumber} is already used in the section`
});

/* AUD-061: promotions, so one can be undone as a whole */
export const promotionBatchRepository = {
  ...createRepository({ table: promotionBatches, queryKey: "promotionBatches" }),

  /* The batch, locked (FOR UPDATE) for the rest of the transaction, or null */
  lockById: async (tenantId, batchId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(promotionBatches)
      .where(scoped(promotionBatches, tenantId, eq(promotionBatches.id, batchId)))
      .for("update");
    return row ?? null;
  }
};
