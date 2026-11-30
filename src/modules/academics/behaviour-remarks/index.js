/* academics/behaviour-remarks: each student's behaviour log book (appreciation, notes,
   concerns, incidents), written by teachers, read by teachers, the student and parents.
   Also the school's categories, follow-up actions, staff notes, merit points and trends. */
export { default as behaviourRemarkRoutes } from "./routes/behaviourRemark.routes.js";
export { default as behaviourCategoryRoutes } from "./routes/behaviourCategory.routes.js";
export { default as behaviourFollowUpRoutes } from "./routes/behaviourFollowUp.routes.js";
export {
  BEHAVIOUR_REMARK_ESCALATED,
  BEHAVIOUR_REMARK_RECORDED,
  behaviourRemarkService
} from "./services/behaviourRemark.service.js";
export { BEHAVIOUR_FOLLOW_UP_ASSIGNED, behaviourFollowUpService } from "./services/behaviourFollowUp.service.js";
export { behaviourTrendsService } from "./services/behaviourTrends.service.js";
export { REMARK_KIND_LABELS, REMARK_SEVERITY_LABELS } from "./constants/behaviourRemark.constants.js";
export { remarkFilters, trendRange } from "./validators/behaviourRemark.validator.js";
