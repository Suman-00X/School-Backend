/* Reading plans: a teacher's duties, a plan by id, and the plans in force that attendance asks about */
import { eq } from "drizzle-orm";
import { forbidden } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays } from "../../../../common/utils/date.util.js";
import { teacherService } from "../../../users/teachers/index.js";
import { substitutions } from "../models/substitution.schema.js";
import { substitutionRepository } from "../repositories/substitution.repository.js";
import { stillNeeded } from "./substitutionCover.service.js";
import { dutyView, planDetails } from "./substitutionViews.service.js";

export const substitutionDutiesService = {
  /* The signed-in teacher's substitution duties in [from, to] (default: the next 7 days) */
  mine: async (ctx, { from, to }) => {
    const teacher = await teacherService.findByUserId(ctx, ctx.userId);
    if (!teacher) throw forbidden("Only teachers have substitution duties");
    const start = from ?? (await tenantToday(ctx.tenantId));
    const end = to ?? addDays(start, 6);
    const rows = await substitutionRepository.findInRange(
      ctx.tenantId,
      { from: start, to: end, conditions: [eq(substitutions.substituteTeacherId, teacher.id)] },
      { with: planDetails }
    );
    return {
      teacherId: teacher.id,
      from: start,
      to: end,
      duties: rows
        .sort((a, b) => a.date.localeCompare(b.date) || a.period.periodNumber - b.period.periodNumber)
        .map(dutyView)
    };
  },

  findById: (ctx, substitutionId) =>
    substitutionRepository.findById(ctx.tenantId, substitutionId, { with: planDetails }),

  /* For attendance: the plan in force for a lesson on a date, or null (also when it is no
     longer needed: the timetabled teacher takes the lesson) */
  planAt: async (ctx, { timetableSlotId, date }) => {
    const plan = await substitutionRepository.findAt(ctx.tenantId, { timetableSlotId, date });
    return plan ? ((await stillNeeded(ctx, [plan]))[0] ?? null) : null;
  },

  /* For attendance: a section's plans still needed on a date, with the substitute's name
     -> [plan view + slot id] */
  forSectionOn: async (ctx, sectionId, date) =>
    (
      await stillNeeded(
        ctx,
        await substitutionRepository.findInRange(
          ctx.tenantId,
          { from: date, to: date, conditions: [eq(substitutions.sectionId, sectionId)] },
          { with: planDetails }
        )
      )
    ).map(dutyView),

  /* For attendance: the lessons a teacher covers on a date (substitute or activity in charge),
     while still needed */
  dutiesOn: async (ctx, teacherId, date) =>
    stillNeeded(
      ctx,
      await substitutionRepository.findInRange(ctx.tenantId, {
        from: date,
        to: date,
        conditions: [eq(substitutions.substituteTeacherId, teacherId)]
      })
    )
};
