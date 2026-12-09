import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { employeeSalaryController as controller } from "../controllers/payroll.controller.js";
import { EMPLOYEE_SALARY_PERMISSIONS as can } from "../permissions/payroll.permissions.js";
import { employeeSalaryValidators as rules } from "../validators/payroll.validator.js";
import { payrollResponses as out } from "../validators/payroll.responses.js";

/* /api/v1/hr/employee-salaries. Revisions are never edited: post a new one. */
const router = createRouter();

router.post(
  "/",
  authorize(can.manage),
  validate(rules.create),
  responds(out.salaryCreated, {
    status: [201, 200],
    description: "The saved revision (201), or with dryRun the arrears it would pay (200, nothing saved)"
  }),
  controller.create
);
router.get("/", authorize(can.read), validate(rules.list), responds(out.salaries, { page: true }), controller.list);
router.get("/:salaryId", authorize(can.read), validate(rules.getById), responds(out.salary), controller.getById);

export default router;
