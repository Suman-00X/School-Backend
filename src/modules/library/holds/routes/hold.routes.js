import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { holdController as controller } from "../controllers/hold.controller.js";
import { HOLD_PERMISSIONS as can } from "../permissions/hold.permissions.js";
import { holdValidators as rules } from "../validators/hold.validator.js";
import { holdResponses as out } from "../validators/hold.responses.js";

/* /api/v1/library/holds: reservations, at the desk */
export const holdRoutes = createRouter();

holdRoutes.post("/", authorize(can.manage), validate(rules.place), responds(out.one), controller.place);
holdRoutes.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
holdRoutes.get("/:holdId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
holdRoutes.post(
  "/:holdId/cancellation",
  authorize(can.manage),
  validate(rules.cancel),
  responds(out.one, { status: 200 }),
  controller.cancel
);

/* /api/v1/library/my-holds: self-service (students, teachers, staff; parents for their children) */
export const myHoldRoutes = createRouter();

myHoldRoutes.get(
  "/",
  authorize(can.own),
  validate(rules.myHolds),
  responds(out.many, { page: true }),
  controller.myHolds
);
myHoldRoutes.post("/", authorize(can.own), validate(rules.placeMine), responds(out.one), controller.placeMine);
myHoldRoutes.post(
  "/:holdId/cancellation",
  authorize(can.own),
  validate(rules.cancelMine),
  responds(out.one, { status: 200 }),
  controller.cancelMine
);
