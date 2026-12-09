import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { feeSlabController as controller } from "../controllers/feeSlab.controller.js";
import { FEE_SLAB_PERMISSIONS as can } from "../permissions/feeSlab.permissions.js";
import { feeSlabValidators as rules } from "../validators/feeSlab.validator.js";
import { feeSlabResponses as out } from "../validators/feeSlab.responses.js";

/* /api/v1/transport/fee-slabs */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.patch("/:feeSlabId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete("/:feeSlabId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
