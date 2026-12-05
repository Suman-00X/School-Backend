import { substitutionCoverService } from "./substitutionCover.service.js";
import { substitutionDutiesService } from "./substitutionDuties.service.js";
import { substitutionPlanningService } from "./substitutionPlanning.service.js";

/* Substitution planning (D-79): on a date, every lesson whose timetabled teacher is away
   needs cover (in the academic year the date falls in). ADMIN plans each one: a substitute teacher, an extra or co-curricular
   activity, or leisure. A lesson nobody plans is a leisure period: no register is due
   and nobody answers for it. Planning is for today and later dates; a past day's plan
   is history. The planned substitute takes the period's register. */

/* The service is assembled from planning (substitutionPlanning.service.js), reading plans
   (substitutionDuties.service.js) and the cover needs worked out from the timetable and calendar
   (substitutionCover.service.js); views are in substitutionViews.service.js */
export { SUBSTITUTION_ASSIGNED, SUBSTITUTION_CANCELLED } from "./substitutionPlanning.service.js";

export const substitutionService = {
  plan: substitutionPlanningService.plan,
  summary: substitutionCoverService.summary,
  candidates: substitutionPlanningService.candidates,
  assign: substitutionPlanningService.assign,
  cancel: substitutionPlanningService.cancel,
  cancelForLessons: substitutionPlanningService.cancelForLessons,
  notifyCancelled: substitutionPlanningService.notifyCancelled,
  mine: substitutionDutiesService.mine,
  findById: substitutionDutiesService.findById,
  planAt: substitutionDutiesService.planAt,
  forSectionOn: substitutionDutiesService.forSectionOn,
  dutiesOn: substitutionDutiesService.dutiesOn,
  coverage: substitutionCoverService.coverage
};
