import { onBecameCurrent } from "../../academic-years/index.js";
import { enrollmentLifecycleService } from "./enrollmentLifecycle.service.js";
import { enrollmentLookupService } from "./enrollmentLookup.service.js";
import { enrollmentPromotionService } from "./enrollmentPromotion.service.js";

/* Enrollments: the service is assembled from enrolling (enrollmentLifecycle.service.js), promotion
   (enrollmentPromotion.service.js) and the reads other submodules use (enrollmentLookup.service.js);
   the rules live in enrollmentRules.service.js and extra reads in repositories/enrollment.queries.js */
export { STUDENT_LEFT } from "./enrollmentRules.service.js";

export const enrollmentService = {
  list: enrollmentLifecycleService.list,
  create: enrollmentLifecycleService.create,
  enroll: enrollmentLifecycleService.enroll,
  update: enrollmentLifecycleService.update,
  closeForLeaving: enrollmentLifecycleService.closeForLeaving,
  announceLeft: enrollmentLifecycleService.announceLeft,
  promote: enrollmentPromotionService.promote,
  promoteSection: enrollmentPromotionService.promoteSection,
  listPromotions: enrollmentPromotionService.listPromotions,
  undoPromotion: enrollmentPromotionService.undoPromotion,
  closeDeferredSources: enrollmentPromotionService.closeDeferredSources,
  assertAgeFits: enrollmentLookupService.assertAgeFits,
  findRoster: enrollmentLookupService.findRoster,
  findRosters: enrollmentLookupService.findRosters,
  sectionIdsWithStudents: enrollmentLookupService.sectionIdsWithStudents,
  findForStudent: enrollmentLookupService.findForStudent,
  findAllForStudent: enrollmentLookupService.findAllForStudent,
  isStudentInSection: enrollmentLookupService.isStudentInSection
};

/* When a year becomes current, the old enrollments its early promotions kept open close */
onBecameCurrent((ctx, academicYearId, options) => enrollmentService.closeDeferredSources(ctx, academicYearId, options));
