import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { documented } from "../../../../common/openapi/openapi.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { allocationController as controller } from "../controllers/allocation.controller.js";
import { ALLOCATION_PERMISSIONS as can } from "../permissions/allocation.permissions.js";
import { allocationValidators as rules } from "../validators/allocation.validator.js";
import { allocationResponses as out } from "../validators/allocation.responses.js";

/* /api/v1/hostel/allocation-rollovers: year-end, residents keep their beds into the next year.
   `inYear`: the year they come from (current year, or X-Academic-Year-Id) */
const router = createRouter();

router.post(
  "/",
  authorize(can.manage),
  validate(rules.rollover),
  inYear,
  responds(out.rollover),
  documented({
    responses: {
      201: { description: "Residents continued into the next year", data: out.rollover },
      200: { description: "A dry run (nothing saved), or nobody could continue", data: out.rollover }
    }
  }),
  controller.rollover
);

export default router;
