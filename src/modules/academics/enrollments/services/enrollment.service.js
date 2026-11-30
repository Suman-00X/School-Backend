import { and, eq, inArray } from "drizzle-orm";
import { createCrudService } from "../../../../common/crud/crudService.js";
import { db, transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { AppError, ERROR_CODES, conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { studentService } from "../../../users/students/index.js";
import { sectionService } from "../../sections/index.js";
import { teachingScope } from "../../teacher-assignments/index.js";
import { certificates } from "../../certificates/models/certificate.schema.js";
import { nextRollNumber } from "../../shared/utils/codes.util.js";
import { studentEnrollments as enrollments } from "../models/enrollment.schema.js";
import { enrollmentRepository } from "../repositories/enrollment.repository.js";
import { rollNumberService } from "./rollNumber.service.js";

/* A student left the school (not a promotion): other modules release what they hold
   (transport seat, hostel bed). Payload: { tenantId, studentId, academicYearId, enrollmentId } */
export const STUDENT_LEFT = "academics.enrollment.left";

const announceLeaving = (ctx, enrollment) =>
  publish(STUDENT_LEFT, {
    tenantId: ctx.tenantId,
    studentId: enrollment.studentId,
    academicYearId: enrollment.academicYearId,
    enrollmentId: enrollment.id
  });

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

const isEnrolledInYear = (ctx, academicYearId, studentId, options) =>
  enrollmentRepository.exists(
    ctx.tenantId,
    [eq(enrollments.academicYearId, academicYearId), eq(enrollments.studentId, studentId)],
    options
  );

/* Transfer certificates in force (issued, not cancelled) of some students: Map studentId ->
   serial number. Read from the table itself, as certificates build on enrollments. */
const transfersInForce = async (ctx, studentIds, { dbc = db } = {}) => {
  if (!studentIds.length) return new Map();
  const rows = await dbc
    .select({ studentId: certificates.studentId, serialNumber: certificates.serialNumber })
    .from(certificates)
    .where(
      and(
        eq(certificates.tenantId, ctx.tenantId),
        eq(certificates.isActive, true),
        eq(certificates.type, "TRANSFER"),
        eq(certificates.status, "ISSUED"),
        inArray(certificates.studentId, studentIds)
      )
    );
  return new Map(rows.map(row => [row.studentId, row.serialNumber]));
};

const sectionLabel = section => `${section.class?.className}-${section.sectionName}`;

/* 409 when a row of the section already holds the roll number (students who left and removed
   rows keep theirs: the numbers are unique across all of them). Names the section and, unless
   the row was removed, the student, with the field for forms. */
const assertRollNumberFree = async (ctx, section, rollNumber, { dbc, exceptId } = {}) => {
  const holder = await enrollmentRepository.findRollNumberHolder(ctx.tenantId, section.id, rollNumber, {
    dbc,
    exceptId
  });
  if (!holder) return;
  const where = `already used in ${sectionLabel(section)}`;
  const by = holder.isActive ? `, by ${[holder.firstName, holder.lastName].filter(Boolean).join(" ")}` : "";
  throw new AppError(409, ERROR_CODES.CONFLICT, `Roll number ${rollNumber} is ${where}${by}`, [
    { location: "body", field: "rollNumber", message: `is ${where}${by}` }
  ]);
};

/* The next number of the section's series that no row holds yet (a number typed in by hand
   may be ahead of the series) */
const freeRollNumber = async (ctx, placement, { dbc }) => {
  for (;;) {
    const candidate = await nextRollNumber(ctx.tenantId, placement, { dbc });
    if (!(await enrollmentRepository.findRollNumberHolder(ctx.tenantId, placement.section.id, candidate, { dbc })))
      return candidate;
  }
};

const transferReason = serialNumber =>
  `A transfer certificate is in force (${serialNumber}): mark the student as left, or cancel the TC first`;

export const enrollmentService = {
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
    return enrollmentService.enroll(ctx, data);
  },

  /* Shared by create, admission and promotion. `placement` (from
     sectionService.getPlacement) skips re-reading the section; `dbc` joins a transaction. */
  enroll: async (
    ctx,
    { studentId, sectionId, rollNumber, admissionType = "NEW", description },
    { dbc, placement } = {}
  ) => {
    const place = placement ?? (await sectionService.getPlacement(ctx, ctx.academicYearId, sectionId));
    const academicYearId = place.academicYear.id;

    if (await isEnrolledInYear(ctx, academicYearId, studentId, { dbc })) {
      throw conflict("The student is already enrolled in this academic year");
    }

    if (rollNumber) await assertRollNumberFree(ctx, place.section, rollNumber, { dbc });

    return enrollmentRepository.create(
      ctx.tenantId,
      {
        academicYearId,
        studentId,
        sectionId: place.section.id,
        rollNumber: rollNumber ?? (await freeRollNumber(ctx, place, { dbc })),
        admissionType,
        description,
        status: "ACTIVE"
      },
      { dbc }
    );
  },

  update: async (ctx, enrollmentId, data) => {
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
    const updated = await enrollmentRepository.update(ctx.tenantId, enrollmentId, data);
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
  },

  /* Move a student from their section in one year to a section in the next */
  promote: async (ctx, { studentId, fromAcademicYearId, toAcademicYearId, toSectionId, admissionType }) => {
    const placement = await sectionService.getPlacement(ctx, toAcademicYearId, toSectionId);

    if (await isEnrolledInYear(ctx, toAcademicYearId, studentId)) {
      throw conflict("The student has already been promoted to this academic year");
    }

    const previous = await enrollmentRepository.findOne(ctx.tenantId, [
      eq(enrollments.studentId, studentId),
      eq(enrollments.academicYearId, fromAcademicYearId),
      eq(enrollments.status, "ACTIVE")
    ]);
    if (!previous) throw unprocessable("The student has no active enrollment in the source academic year");

    const transfer = (await transfersInForce(ctx, [studentId])).get(studentId);
    if (transfer) throw conflict(transferReason(transfer));

    return transaction(async tx => {
      const enrollment = await enrollmentService.enroll(
        ctx,
        { studentId, sectionId: toSectionId, admissionType },
        { dbc: tx, placement }
      );
      await enrollmentRepository.update(ctx.tenantId, previous.id, { status: "LEFT" }, { dbc: tx });
      return enrollment;
    });
  },

  /* Year-end promotion of a whole section. Every active student is promoted to
     toSectionId unless an override says REPEAT (into another section of the
     target year) or LEAVE (enrollment closed, no new one). All in one transaction.
     Students are enrolled in the order of the school's roll-number rule for the target
     year, so a new section is numbered by the rule; one that already has students keeps
     their numbers and the newcomers follow, in rule order. */
  promoteSection: async (ctx, { fromSectionId, toAcademicYearId, toSectionId, overrides = [] }) => {
    const fromSection = await sectionService.findById(ctx, fromSectionId);
    if (!fromSection) throw notFound("Section");
    if (fromSection.academicYearId === toAcademicYearId) {
      throw unprocessable("Students must be promoted into a different academic year");
    }

    const roster = await enrollmentService.findRoster(ctx, fromSectionId);
    const actionOf = new Map(overrides.map(o => [o.studentId, o]));
    const strangers = overrides.filter(o => !roster.some(e => e.studentId === o.studentId));
    if (strangers.length) {
      throw unprocessable(`${strangers.length} override(s) name students who are not active in the section`);
    }

    /* Resolve each target section once */
    const placements = new Map();
    const placementFor = async sectionId => {
      if (!placements.has(sectionId))
        placements.set(sectionId, await sectionService.getPlacement(ctx, toAcademicYearId, sectionId));
      return placements.get(sectionId);
    };
    const { academicYear: toYear } = await placementFor(toSectionId);
    for (const override of overrides) {
      if (override.action === "REPEAT") await placementFor(override.toSectionId);
    }
    const inRuleOrder = await rollNumberService.orderForYear(ctx, toYear, fromSectionId, roster);

    const summary = { promoted: 0, repeated: 0, left: 0, skipped: [] };
    const created = [];
    const leavers = [];

    await transaction(async tx => {
      /* A student with a TC in force is leaving, so is not moved on (LEAVE still closes them) */
      const studentIds = inRuleOrder.map(enrollment => enrollment.studentId);
      const transfers = await transfersInForce(ctx, studentIds, { dbc: tx });
      for (const enrollment of inRuleOrder) {
        const override = actionOf.get(enrollment.studentId);
        const action = override?.action ?? "PROMOTE";

        if (action !== "LEAVE" && transfers.has(enrollment.studentId)) {
          summary.skipped.push({
            studentId: enrollment.studentId,
            reason: transferReason(transfers.get(enrollment.studentId))
          });
          continue;
        }

        if (action !== "LEAVE" && (await isEnrolledInYear(ctx, toAcademicYearId, enrollment.studentId, { dbc: tx }))) {
          summary.skipped.push({
            studentId: enrollment.studentId,
            reason: "Already enrolled in the target academic year"
          });
          continue;
        }

        if (action !== "LEAVE") {
          const target = action === "REPEAT" ? override.toSectionId : (override?.toSectionId ?? toSectionId);
          created.push(
            await enrollmentService.enroll(
              ctx,
              {
                studentId: enrollment.studentId,
                sectionId: target,
                admissionType: action === "REPEAT" ? "REPEAT" : "PROMOTED"
              },
              { dbc: tx, placement: await placementFor(target) }
            )
          );
        }
        await enrollmentRepository.update(ctx.tenantId, enrollment.id, { status: "LEFT" }, { dbc: tx });

        if (action === "PROMOTE") summary.promoted++;
        else if (action === "REPEAT") summary.repeated++;
        else {
          summary.left++;
          leavers.push(enrollment);
        }
      }
    });
    /* After commit: only students who really left are announced */
    for (const enrollment of leavers) await announceLeaving(ctx, enrollment);

    return { ...summary, enrollments: created };
  },

  /* For other submodules */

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
