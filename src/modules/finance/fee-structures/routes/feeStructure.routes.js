import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { feeStructureController as controller } from "../controllers/feeStructure.controller.js";
import { FEE_STRUCTURE_PERMISSIONS as can } from "../permissions/feeStructure.permissions.js";
import { feeStructureValidators as rules } from "../validators/feeStructure.validator.js";
import { feeStructureResponses as out } from "../validators/feeStructure.responses.js";

/* /api/v1/finance/fee-structures */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), inYear, responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), inYear, responds(out.many, { page: true }), controller.list);
router.get("/:feeStructureId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:feeStructureId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete(
  "/:feeStructureId",
  authorize(can.manage),
  validate(rules.remove),
  responds(out.removed),
  controller.remove
);

export default router;
