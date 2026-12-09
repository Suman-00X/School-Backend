import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { salaryComponentController as controller } from "../controllers/payroll.controller.js";
import { SALARY_COMPONENT_PERMISSIONS as can } from "../permissions/payroll.permissions.js";
import { salaryComponentValidators as rules } from "../validators/payroll.validator.js";
import { payrollResponses as out } from "../validators/payroll.responses.js";

/* /api/v1/hr/salary-components */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.component), controller.create);
router.get(
  "/",
  authorize(can.read),
  validate(rules.list),
  responds(out.componentsUsage, { page: true }),
  controller.list
);
router.get(
  "/:componentId",
  authorize(can.read),
  validate(rules.getById),
  responds(out.componentUsage),
  controller.getById
);
router.patch(
  "/:componentId",
  authorize(can.manage),
  validate(rules.update),
  responds(out.component),
  controller.update
);
router.delete("/:componentId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
