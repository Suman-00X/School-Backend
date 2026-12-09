import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { lateFeeRuleController as controller } from "../controllers/lateFeeRule.controller.js";
import { LATE_FEE_RULE_PERMISSIONS as can } from "../permissions/lateFeeRule.permissions.js";
import { lateFeeRuleValidators as rules } from "../validators/lateFeeRule.validator.js";
import { lateFeeRuleResponses as out } from "../validators/lateFeeRule.responses.js";

/* /api/v1/finance/late-fee-rules */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:lateFeeRuleId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:lateFeeRuleId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete(
  "/:lateFeeRuleId",
  authorize(can.manage),
  validate(rules.remove),
  responds(out.removed),
  controller.remove
);

export default router;
