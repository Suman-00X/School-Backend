import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { feeHeadController as controller } from "../controllers/feeHead.controller.js";
import { FEE_HEAD_PERMISSIONS as can } from "../permissions/feeHead.permissions.js";
import { feeHeadValidators as rules } from "../validators/feeHead.validator.js";
import { feeHeadResponses as out } from "../validators/feeHead.responses.js";

/* /api/v1/finance/fee-heads */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:feeHeadId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:feeHeadId", authorize(can.manage), validate(rules.update), responds(out.updated), controller.update);
router.delete("/:feeHeadId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
