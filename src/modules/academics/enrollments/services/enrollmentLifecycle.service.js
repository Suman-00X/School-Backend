/* Enrolling students: the section's list, enrol (create, admission, promotion), update, closing
   enrollments when a student leaves */
import { eq } from "drizzle-orm";
import { createCrudService } from "../../../../common/crud/crudService.js";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { studentService } from "../../../users/students/index.js";
import { sectionService } from "../../sections/index.js";
import { teachingScope } from "../../teacher-assignments/index.js";
import { studentEnrollments as enrollments } from "../models/enrollment.schema.js";
import { enrollmentRepository } from "../repositories/enrollment.repository.js";
import { isEnrolledInYear } from "../repositories/enrollment.queries.js";
import { announceLeaving, assertRollNumberFree, freeRollNumber, takeSeat } from "./enrollmentRules.service.js";

const base = createCrudService(enrollmentRepository, {
  entity: "Enrollment",
  with: {
    student: {
      columns: { id: true, studentCode: true, admissionNumber: true },
      with: { user: { columns: { firstName: true, lastName: true } } }
    },
    section: { columns: { id: true, sectionName: true } }
  }
});

export const enrollmentLifecycleService = {
  /* Year-scoped: students of one section */
  list: async (ctx, { page, limit, sectionId }) => {
    await teachingScope.assertSection(ctx, sectionId);
    return base.list(ctx, { page, limit }, [
      eq(enrollments.academicYearId, ctx.academicYearId),
      eq(enrollments.sectionId, sectionId)
    ]);
  },

  /* POST /enrollments: an existing student into a section of the resolved year */
  create: async (ctx, data) => {
    if (!(await studentService.exists(ctx, data.studentId))) {
      throw unprocessable("studentId does not refer to an existing student");
    }
    return enrollmentLifecycleService.enroll(ctx, data);
  },

  /* Shared by create, admission and promotion. `placement` (from
     sectionService.getPlacement) skips re-reading the section; `dbc` joins a transaction. */
  enroll: async (
    ctx,
    { studentId, sectionId, rollNumber, admissionType = "NEW", description, capacityOverrideReason },
    { dbc, placement } = {}
  ) => {
    const place = placement ?? (await sectionService.getPlacement(ctx, ctx.academicYearId, sectionId));
    const academicYearId = place.academicYear.id;

    const run = async tx => {
      if (await isEnrolledInYear(ctx, academicYearId, studentId, { dbc: tx })) {
        throw conflict("The student is already enrolled in this academic year");
      }
      const seat = await takeSeat(ctx, place.section.id, { dbc: tx, overrideReason: capacityOverrideReason });

      if (rollNumber) await assertRollNumberFree(ctx, place.section, rollNumber, { dbc: tx });

      return enrollmentRepository.create(
        ctx.tenantId,
        {
          academicYearId,
          studentId,
          sectionId: place.section.id,
          rollNumber: rollNumber ?? (await freeRollNumber(ctx, place, { dbc: tx })),
          admissionType,
          description,
          status: "ACTIVE",
          ...seat
        },
        { dbc: tx }
      );
    };
    return dbc ? run(dbc) : transaction(run);
  },

  update: async (ctx, enrollmentId, { capacityOverrideReason, ...data }, { expectedVersion } = {}) => {
    const existing = await enrollmentRepository.findById(ctx.tenantId, enrollmentId);
    if (!existing) throw notFound("Enrollment");

    if (data.sectionId && !(await sectionService.isInAcademicYear(ctx, existing.academicYearId, data.sectionId))) {
      throw unprocessable("The new section must belong to the same academic year as the enrollment");
    }
    /* A new number, or the old one carried into another section */
    const sectionId = data.sectionId ?? existing.sectionId;
    const rollNumber = data.rollNumber ?? existing.rollNumber;
    if (sectionId !== existing.sectionId || rollNumber !== existing.rollNumber) {
      const section = await sectionService.findById(ctx, sectionId);
      await assertRollNumberFree(ctx, section, rollNumber, { exceptId: enrollmentId });
    }
    /* Moving into another section, or back to ACTIVE, takes a seat there */
    const takesSeat =
      (data.status ?? existing.status) === "ACTIVE" &&
      (sectionId !== existing.sectionId || existing.status !== "ACTIVE");
    const updated = await transaction(async tx => {
      const seat = takesSeat ? await takeSeat(ctx, sectionId, { dbc: tx, overrideReason: capacityOverrideReason }) : {};
      return enrollmentRepository.update(
        ctx.tenantId,
        enrollmentId,
        { ...data, ...seat },
        { dbc: tx, expectedVersion }
      );
    });
    if (data.status === "LEFT" && existing.status !== "LEFT") await announceLeaving(ctx, updated);
    return updated;
  },

  /* The student leaves the school (a transfer certificate): every live (ACTIVE) enrollment is
     closed, whichever year it is in (after a promotion it is the next year's). Joins the
     caller's transaction; pass the result to announceLeft once it has committed. */
  closeForLeaving: async (ctx, studentId, { dbc }) => {
    const live = await enrollmentRepository.findMany(ctx.tenantId, {
      conditions: [eq(enrollments.studentId, studentId), eq(enrollments.status, "ACTIVE")],
      dbc
    });
    const closed = [];
    for (const enrollment of live) {
      const row = await enrollmentRepository.update(
        ctx.tenantId,
        enrollment.id,
        { status: "LEFT" },
        { dbc, conditions: [eq(enrollments.status, "ACTIVE")] }
      );
      if (row) closed.push(row);
    }
    return closed;
  },

  /* After commit: STUDENT_LEFT for each enrollment closeForLeaving closed */
  announceLeft: async (ctx, closed) => {
    for (const enrollment of closed) await announceLeaving(ctx, enrollment);
  }
};
