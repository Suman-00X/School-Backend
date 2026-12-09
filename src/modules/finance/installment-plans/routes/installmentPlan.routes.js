import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { installmentPlanController as controller } from "../controllers/installmentPlan.controller.js";
import { INSTALLMENT_PLAN_PERMISSIONS as can } from "../permissions/installmentPlan.permissions.js";
import { installmentPlanValidators as rules } from "../validators/installmentPlan.validator.js";
import { installmentPlanResponses as out } from "../validators/installmentPlan.responses.js";

/* /api/v1/finance/installment-plans */
export const installmentPlanRoutes = createRouter();
installmentPlanRoutes.post(
  "/",
  authorize(can.manage),
  validate(rules.create),
  inYear,
  responds(out.one),
  controller.create
);
installmentPlanRoutes.get(
  "/",
  authorize(can.read),
  validate(rules.list),
  inYear,
  responds(out.many, { page: true }),
  controller.list
);
installmentPlanRoutes.get(
  "/:installmentPlanId",
  authorize(can.read),
  validate(rules.getById),
  responds(out.one),
  controller.getById
);
installmentPlanRoutes.patch(
  "/:installmentPlanId",
  authorize(can.manage),
  validate(rules.update),
  responds(out.one),
  controller.update
);
installmentPlanRoutes.delete(
  "/:installmentPlanId",
  authorize(can.manage),
  validate(rules.remove),
  responds(out.removed),
  controller.remove
);

/* /api/v1/finance/plan-assignments: which plan each student pays by this year */
export const planAssignmentRoutes = createRouter();
planAssignmentRoutes.get(
  "/",
  authorize(can.read),
  validate(rules.listAssignments),
  inYear,
  responds(out.assignments, { page: true }),
  controller.listAssignments
);
planAssignmentRoutes.post(
  "/",
  authorize(can.assign),
  validate(rules.assign),
  inYear,
  responds(out.assigned, { status: 200 }),
  controller.assign
);
planAssignmentRoutes.post(
  "/bulk",
  authorize(can.assign),
  validate(rules.assignMany),
  inYear,
  responds(out.assignedMany, { status: 200 }),
  controller.assignMany
);
