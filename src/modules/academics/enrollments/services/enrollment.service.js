import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { createCrudService } from "../../../../common/crud/crudService.js";
import { db, transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { hasPermission } from "../../../../common/auth/grants.js";
import {
  AppError,
  ERROR_CODES,
  conflict,
  forbidden,
  invalidField,
  notFound,
  unprocessable
} from "../../../../common/http/errors.js";
import { studentService } from "../../../users/students/index.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { academicYearService, onBecameCurrent } from "../../academic-years/index.js";
import { sectionService } from "../../sections/index.js";
import { teachingScope } from "../../teacher-assignments/index.js";
import { certificates } from "../../certificates/models/certificate.schema.js";
import { CLASS_LEVELS } from "../../shared/constants/academic.constants.js";
import { nextRollNumber } from "../../shared/utils/codes.util.js";
import { promotionBatches, studentEnrollments as enrollments } from "../models/enrollment.schema.js";
import { ENROLLMENT_PERMISSIONS } from "../permissions/enrollment.permissions.js";
import { enrollmentRepository, promotionBatchRepository } from "../repositories/enrollment.repository.js";
import { enrollmentPolicyRepository } from "../repositories/enrollmentPolicy.repository.js";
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

/* AUD-053: a section holds at most `capacity` students (ACTIVE enrollments). Counted under the
   section's row lock, so concurrent admissions cannot both take its last seat. Someone with
   academics.enrollments.overrideCapacity (ADMIN) may place a student over capacity with a
   reason, which is recorded on the enrollment. -> the override columns to store ({} when within
   capacity). Must run in a transaction (dbc). */
const takeSeat = async (ctx, sectionId, { dbc, overrideReason }) => {
  const section = await sectionService.lockForEnrollment(ctx, sectionId, { dbc });
  if (!section || section.capacity === null || section.capacity === undefined) return {};
  const taken = await enrollmentRepository.count(
    ctx.tenantId,
    [eq(enrollments.sectionId, sectionId), eq(enrollments.status, "ACTIVE")],
    { dbc }
  );
  if (taken < section.capacity) return {};
  const label = sectionLabel((await sectionService.findById(ctx, sectionId)) ?? section);
  if (!overrideReason) {
    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      `${label} is full (${taken} of ${section.capacity} seats taken). Choose another section, raise its capacity, or an administrator can place the student over capacity with a reason.`,
      [
        {
          location: "body",
          field: "capacityOverrideReason",
          message: `is required to place a student in ${label} over its capacity of ${section.capacity}`,
          section: { id: section.id, name: label, capacity: section.capacity, enrolled: taken }
        }
      ]
    );
  }
  if (!(await hasPermission(ctx, ENROLLMENT_PERMISSIONS.overrideCapacity))) {
    throw forbidden(
      `${label} is full (${taken} of ${section.capacity}): only an administrator can place a student over its capacity`
    );
  }
  return {
    capacityOverrideReason: overrideReason,
    capacityOverriddenBy: ctx.userId ?? null,
    capacityOverriddenAt: new Date()
  };
};

/* AUD-059: the usual age of a class level at the start of the year (Nursery 3, LKG 4, UKG 5,
   Class n: n + 5) */
const USUAL_AGE = Object.fromEntries(CLASS_LEVELS.map(({ level, classOrder }) => [level, classOrder + 2]));
const MIN_STUDENT_AGE = 2;

/* Whole years from dob to `on` ("YYYY-MM-DD" strings) */
const ageOn = (dob, on) => {
  const [y1, m1, d1] = dob.split("-").map(Number);
  const [y2, m2, d2] = on.split("-").map(Number);
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
};

/* AUD-061: a promotion before the source year has ended is confirmed (confirmEarly) and
   deferred: the old enrollments stay ACTIVE until the target year becomes current, unless it
   already is. The refusal states the effect. -> { early, deferred } */
const promotionTiming = async (ctx, { fromYear, toYear, what, where, confirmEarly }) => {
  const today = await tenantToday(ctx.tenantId);
  const early = today <= fromYear.endDate;
  const deferred = early && !toYear.isCurrent;
  if (early && !confirmEarly) {
    throw new AppError(
      422,
      ERROR_CODES.UNPROCESSABLE_ENTITY,
      `${fromYear.yearName} runs until ${fromYear.endDate}. ${what} enrols the students in ${toYear.yearName}${
        deferred
          ? ` and keeps them in ${where} (registers, marks, fees) until ${toYear.yearName} becomes the current year`
          : ` and closes their ${fromYear.yearName} enrollments at once`
      }; it can be undone. Send confirmEarly: true to go ahead.`,
      [{ location: "body", field: "confirmEarly", message: "is required before the year ends", deferred }]
    );
  }
  return { early, deferred };
};

/* A batch as the API shows it */
const batchView = batch => ({
  id: batch.id,
  fromAcademicYearId: batch.fromAcademicYearId,
  toAcademicYearId: batch.toAcademicYearId,
  fromSectionId: batch.fromSectionId,
  toSectionId: batch.toSectionId,
  deferred: batch.deferred,
  sourcesClosedAt: batch.sourcesClosedAt,
  createdAt: batch.createdAt,
  createdBy: batch.createdBy,
  undoneAt: batch.undoneAt ?? null,
  counts: {
    promoted: batch.items.filter(item => item.action === "PROMOTE").length,
    repeated: batch.items.filter(item => item.action === "REPEAT").length,
    left: batch.items.filter(item => item.action === "LEAVE").length
  },
  items: batch.items
});

/* An open (deferred) LEAVE of an earlier promotion for this enrollment */
const isLeavingByBatch = async (ctx, enrollmentId, { dbc }) => {
  const [row] = await dbc
    .select({ id: promotionBatches.id })
    .from(promotionBatches)
    .where(
      and(
        eq(promotionBatches.tenantId, ctx.tenantId),
        eq(promotionBatches.isActive, true),
        isNull(promotionBatches.undoneAt),
        isNull(promotionBatches.sourcesClosedAt),
        sql`${promotionBatches.items} @> ${JSON.stringify([{ sourceEnrollmentId: enrollmentId, action: "LEAVE" }])}::jsonb`
      )
    )
    .limit(1);
  return Boolean(row);
};

/* What students already have in a year that undoing their enrollment would orphan, in words
   (["they have attendance", "marks", "invoices"], those present) */
const usedInYear = async (ctx, academicYearId, studentIds) => {
  if (!studentIds.length) return [];
  const ids = sql.join(
    studentIds.map(id => sql`${id}`),
    sql`, `
  );
  const inYear = table =>
    sql`EXISTS (SELECT 1 FROM ${sql.identifier(table)} WHERE tenant_id = ${ctx.tenantId} AND is_active
      AND academic_year_id = ${academicYearId} AND student_id IN (${ids}))`;
  const { rows } = await db.execute(
    sql`SELECT ${inYear("attendance_records")} AS attendance, ${inYear("marks")} AS marks, ${inYear("invoices")} AS invoices`
  );
  const [found] = rows;
  return [found.attendance && "they have attendance", found.marks && "marks", found.invoices && "invoices"].filter(
    Boolean
  );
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
  },

  /* Move a student from their section in one year to a section in the next (a promotion
     batch of one, so it can be undone). Before the source year has ended it needs
     confirmEarly, and the old enrollment stays ACTIVE until the target year becomes current
     (AUD-061). -> the new enrollment, with promotionBatchId and deferred */
  promote: async (
    ctx,
    {
      studentId,
      fromAcademicYearId,
      toAcademicYearId,
      toSectionId,
      admissionType,
      capacityOverrideReason,
      confirmEarly
    }
  ) => {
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

    const fromYear = await academicYearService.findById(ctx, fromAcademicYearId);
    const { deferred } = await promotionTiming(ctx, {
      fromYear,
      toYear: placement.academicYear,
      what: "Promoting the student now",
      where: "their current section",
      confirmEarly
    });

    return transaction(async tx => {
      const enrollment = await enrollmentService.enroll(
        ctx,
        { studentId, sectionId: toSectionId, admissionType, capacityOverrideReason },
        { dbc: tx, placement }
      );
      if (!deferred) await enrollmentRepository.update(ctx.tenantId, previous.id, { status: "LEFT" }, { dbc: tx });
      const batch = await promotionBatchRepository.create(
        ctx.tenantId,
        {
          fromAcademicYearId,
          toAcademicYearId,
          fromSectionId: null,
          toSectionId,
          items: [{ studentId, action: "PROMOTE", sourceEnrollmentId: previous.id, targetEnrollmentId: enrollment.id }],
          deferred,
          sourcesClosedAt: deferred ? null : new Date(),
          createdBy: ctx.userId ?? null
        },
        { dbc: tx }
      );
      return { ...enrollment, promotionBatchId: batch.id, deferred };
    });
  },

  /* Year-end promotion of a whole section. Every active student is promoted to
     toSectionId unless an override says REPEAT (into another section of the
     target year) or LEAVE (enrollment closed, no new one). All in one transaction, kept as
     a promotion batch that can be undone. Students are enrolled in the order of the school's
     roll-number rule for the target year, so a new section is numbered by the rule; one that
     already has students keeps their numbers and the newcomers follow, in rule order.
     Before the source year has ended it needs confirmEarly, and the section keeps its students
     (registers, marks, leavers too) until the target year becomes current (AUD-061). */
  promoteSection: async (
    ctx,
    { fromSectionId, toAcademicYearId, toSectionId, overrides = [], capacityOverrideReason, confirmEarly }
  ) => {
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
    const fromYear = await academicYearService.findById(ctx, fromSection.academicYearId);
    const { deferred } = await promotionTiming(ctx, {
      fromYear,
      toYear,
      what: `Promoting ${sectionLabel(fromSection)} now`,
      where: sectionLabel(fromSection),
      confirmEarly
    });
    const inRuleOrder = await rollNumberService.orderForYear(ctx, toYear, fromSectionId, roster);

    const summary = { promoted: 0, repeated: 0, left: 0, skipped: [] };
    const created = [];
    const leavers = [];
    const items = [];

    const batch = await transaction(async tx => {
      /* A student with a TC in force is leaving, so is not moved on (LEAVE still closes them) */
      const studentIds = inRuleOrder.map(enrollment => enrollment.studentId);
      const transfers = await transfersInForce(ctx, studentIds, { dbc: tx });
      for (const enrollment of inRuleOrder) {
        const override = actionOf.get(enrollment.studentId);
        const action = override?.action ?? "PROMOTE";

        /* Marked to leave by an earlier promotion that still keeps them here until the switch */
        if (await isLeavingByBatch(ctx, enrollment.id, { dbc: tx })) {
          summary.skipped.push({
            studentId: enrollment.studentId,
            reason: "Leaving at the end of the year (an earlier promotion): undo that promotion to change it"
          });
          continue;
        }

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

        let target = null;
        if (action !== "LEAVE") {
          const sectionId = action === "REPEAT" ? override.toSectionId : (override?.toSectionId ?? toSectionId);
          target = await enrollmentService.enroll(
            ctx,
            {
              studentId: enrollment.studentId,
              sectionId,
              admissionType: action === "REPEAT" ? "REPEAT" : "PROMOTED",
              capacityOverrideReason
            },
            { dbc: tx, placement: await placementFor(sectionId) }
          );
          created.push(target);
        }
        if (!deferred) await enrollmentRepository.update(ctx.tenantId, enrollment.id, { status: "LEFT" }, { dbc: tx });
        items.push({
          studentId: enrollment.studentId,
          action,
          sourceEnrollmentId: enrollment.id,
          targetEnrollmentId: target?.id ?? null
        });

        if (action === "PROMOTE") summary.promoted++;
        else if (action === "REPEAT") summary.repeated++;
        else {
          summary.left++;
          leavers.push(enrollment);
        }
      }
      if (!items.length) return null;
      return promotionBatchRepository.create(
        ctx.tenantId,
        {
          fromAcademicYearId: fromSection.academicYearId,
          toAcademicYearId,
          fromSectionId,
          toSectionId,
          items,
          deferred,
          sourcesClosedAt: deferred ? null : new Date(),
          createdBy: ctx.userId ?? null
        },
        { dbc: tx }
      );
    });
    /* After commit: only students who really left are announced (deferred: at the switch) */
    if (!deferred) for (const enrollment of leavers) await announceLeaving(ctx, enrollment);

    return {
      ...summary,
      deferred,
      promotionBatchId: batch?.id ?? null,
      fromYearName: fromYear.yearName,
      toYearName: toYear.yearName,
      enrollments: created
    };
  },

  /* Promotions of a year (the header's year as the source), newest first: what can be undone */
  listPromotions: async (ctx, { page, limit, fromSectionId }) => {
    const result = await promotionBatchRepository.list(ctx.tenantId, {
      page,
      limit,
      conditions: [
        eq(promotionBatches.fromAcademicYearId, ctx.academicYearId),
        fromSectionId && eq(promotionBatches.fromSectionId, fromSectionId)
      ].filter(Boolean)
    });
    return { ...result, rows: result.rows.map(batchView) };
  },

  /* Undo a promotion as one action: its new enrollments are removed and the old ones are open
     (ACTIVE) again, as before it ran. Refused (409, naming them) once the students have
     attendance, marks or invoices in the new year, or when either year is archived. */
  undoPromotion: async (ctx, batchId) => {
    const batch = await promotionBatchRepository.findById(ctx.tenantId, batchId);
    if (!batch) throw notFound("Promotion");
    if (batch.undoneAt) throw conflict("This promotion has already been undone");
    for (const yearId of [batch.fromAcademicYearId, batch.toAcademicYearId]) {
      await academicYearService.assertWritable(ctx, yearId, "its enrollments");
    }
    const targets = batch.items.map(item => item.targetEnrollmentId).filter(Boolean);
    const students = batch.items.filter(item => item.targetEnrollmentId).map(item => item.studentId);
    const used = await usedInYear(ctx, batch.toAcademicYearId, students);
    if (used.length) {
      throw conflict(
        `This promotion cannot be undone: ${used.join(", ")} in the new year already. Move or mark those students one by one instead.`
      );
    }

    const result = await transaction(async tx => {
      const locked = await promotionBatchRepository.lockById(ctx.tenantId, batchId, { dbc: tx });
      if (!locked || locked.undoneAt) throw conflict("This promotion has already been undone");
      if (targets.length) {
        await tx
          .delete(enrollments)
          .where(
            and(
              eq(enrollments.tenantId, ctx.tenantId),
              inArray(enrollments.id, targets),
              eq(enrollments.isActive, true)
            )
          );
      }
      /* Old enrollments this promotion closed are open again */
      let reopened = 0;
      if (locked.sourcesClosedAt) {
        for (const item of locked.items) {
          const row = await enrollmentRepository.update(
            ctx.tenantId,
            item.sourceEnrollmentId,
            { status: "ACTIVE" },
            { dbc: tx, conditions: [eq(enrollments.status, "LEFT")] }
          );
          if (row) reopened++;
        }
      }
      await promotionBatchRepository.update(
        ctx.tenantId,
        batchId,
        { undoneAt: new Date(), undoneBy: ctx.userId ?? null },
        { dbc: tx }
      );
      return { removed: targets.length, reopened };
    });
    return { ...batchView({ ...batch, undoneAt: new Date() }), ...result };
  },

  /* The target year became current: close the old enrollments its early promotions left open
     (the leavers are announced after commit). Registered with the year switch. */
  closeDeferredSources: async (ctx, academicYearId, { dbc }) => {
    const batches = await promotionBatchRepository.findMany(ctx.tenantId, {
      conditions: [
        eq(promotionBatches.toAcademicYearId, academicYearId),
        eq(promotionBatches.deferred, true),
        isNull(promotionBatches.sourcesClosedAt),
        isNull(promotionBatches.undoneAt)
      ],
      dbc
    });
    const leavers = [];
    for (const batch of batches) {
      for (const item of batch.items) {
        const row = await enrollmentRepository.update(
          ctx.tenantId,
          item.sourceEnrollmentId,
          { status: "LEFT" },
          { dbc, conditions: [eq(enrollments.status, "ACTIVE")] }
        );
        if (row && item.action === "LEAVE") leavers.push(row);
      }
      await promotionBatchRepository.update(ctx.tenantId, batch.id, { sourcesClosedAt: new Date() }, { dbc });
    }
    return leavers.length ? () => enrollmentService.announceLeft(ctx, leavers) : null;
  },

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

/* When a year becomes current, the old enrollments its early promotions kept open close */
onBecameCurrent((ctx, academicYearId, options) => enrollmentService.closeDeferredSources(ctx, academicYearId, options));
