import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { circulationRuleController as controller } from "../controllers/circulationRule.controller.js";
import { CIRCULATION_RULE_PERMISSIONS as can } from "../permissions/circulationRule.permissions.js";
import { circulationRuleValidators as rules } from "../validators/circulationRule.validator.js";
import { circulationRuleResponses as out } from "../validators/circulationRule.responses.js";

/* /api/v1/library/circulation-rules */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:ruleId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:ruleId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete("/:ruleId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
