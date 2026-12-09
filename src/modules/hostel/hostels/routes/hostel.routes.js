import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { hostelController as controller } from "../controllers/hostel.controller.js";
import { HOSTEL_PERMISSIONS as can } from "../permissions/hostel.permissions.js";
import { hostelValidators as rules } from "../validators/hostel.validator.js";
import { hostelResponses as out } from "../validators/hostel.responses.js";

/* /api/v1/hostel/hostels */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:hostelId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.get(
  "/:hostelId/occupancy",
  authorize(can.read),
  validate(rules.occupancy),
  responds(out.occupancy),
  controller.occupancy
);
router.patch("/:hostelId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete("/:hostelId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
