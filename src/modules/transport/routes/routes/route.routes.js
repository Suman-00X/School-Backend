import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { routeController as controller } from "../controllers/route.controller.js";
import { ROUTE_PERMISSIONS as can } from "../permissions/route.permissions.js";
import { routeValidators as rules } from "../validators/route.validator.js";
import { routeResponses as out } from "../validators/route.responses.js";

/* /api/v1/transport/routes. Reads count occupancy in the current year (or X-Academic-Year-Id). */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), inYear, responds(out.many, { page: true }), controller.list);
router.get("/:routeId", authorize(can.read), validate(rules.getById), inYear, responds(out.one), controller.getById);
router.patch("/:routeId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete("/:routeId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
