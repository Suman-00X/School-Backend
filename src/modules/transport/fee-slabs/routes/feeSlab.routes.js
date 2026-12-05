import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { feeSlabController as controller } from "../controllers/feeSlab.controller.js";
import { FEE_SLAB_PERMISSIONS as can } from "../permissions/feeSlab.permissions.js";
import { feeSlabValidators as rules } from "../validators/feeSlab.validator.js";

/* /api/v1/transport/fee-slabs */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), controller.create);
router.get("/", authorize(can.read), validate(rules.list), controller.list);
router.patch("/:feeSlabId", authorize(can.manage), validate(rules.update), controller.update);
router.delete("/:feeSlabId", authorize(can.manage), validate(rules.remove), controller.remove);

export default router;
