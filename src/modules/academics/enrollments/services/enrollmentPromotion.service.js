/* Promotion: one student or a whole section into the next year as an undoable batch, listing and
   undoing batches, closing deferred sources at the year switch */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { academicYearService } from "../../academic-years/index.js";
import { sectionService } from "../../sections/index.js";
import { promotionBatches, studentEnrollments as enrollments } from "../models/enrollment.schema.js";
import { enrollmentRepository, promotionBatchRepository } from "../repositories/enrollment.repository.js";
import {
  isEnrolledInYear,
  isLeavingByBatch,
  transfersInForce,
  usedInYear
} from "../repositories/enrollment.queries.js";
import { enrollmentLifecycleService } from "./enrollmentLifecycle.service.js";
import { enrollmentLookupService } from "./enrollmentLookup.service.js";
import { announceLeaving, batchView, promotionTiming, transferReason } from "./enrollmentRules.service.js";
import { rollNumberService } from "./rollNumber.service.js";
import { sectionLabel } from "../../shared/utils/section.util.js";
import { plural } from "../../../../common/utils/format.util.js";

export const enrollmentPromotionService = {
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
      const enrollment = await enrollmentLifecycleService.enroll(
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

    const roster = await enrollmentLookupService.findRoster(ctx, fromSectionId);
    const actionOf = new Map(overrides.map(o => [o.studentId, o]));
    const strangers = overrides.filter(o => !roster.some(e => e.studentId === o.studentId));
    if (strangers.length) {
      throw unprocessable(
        `${plural(strangers.length, "override")} ${strangers.length === 1 ? "names" : "name"} students who are not active in the section`
      );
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
          target = await enrollmentLifecycleService.enroll(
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
    return leavers.length ? () => enrollmentLifecycleService.announceLeft(ctx, leavers) : null;
  }
};
