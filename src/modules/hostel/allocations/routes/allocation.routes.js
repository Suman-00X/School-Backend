import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { allocationController as controller } from "../controllers/allocation.controller.js";
import { ALLOCATION_PERMISSIONS as can } from "../permissions/allocation.permissions.js";
import { allocationValidators as rules } from "../validators/allocation.validator.js";
import { allocationResponses as out } from "../validators/allocation.responses.js";

/* /api/v1/hostel/allocations: beds by date range (not tied to an academic year) */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:allocationId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:allocationId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.post(
  "/:allocationId/vacate",
  authorize(can.manage),
  validate(rules.vacate),
  responds(out.one, { status: 200 }),
  controller.vacate
);
router.post(
  "/:allocationId/cancellation",
  authorize(can.manage),
  validate(rules.cancel),
  responds(out.cancelled, { status: 200 }),
  controller.cancel
);
router.post(
  "/:allocationId/transfer",
  authorize(can.manage),
  validate(rules.transfer),
  responds(out.one),
  controller.transfer
);

export default router;
