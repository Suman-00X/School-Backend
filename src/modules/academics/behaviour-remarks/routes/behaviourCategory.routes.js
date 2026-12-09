import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { behaviourCategoryController as controller } from "../controllers/behaviourCategory.controller.js";
import { BEHAVIOUR_CATEGORY_PERMISSIONS as can } from "../permissions/behaviourRemark.permissions.js";
import { behaviourCategoryValidators as rules } from "../validators/behaviourRemark.validator.js";
import { behaviourResponses as out } from "../validators/behaviourRemark.responses.js";

/* /api/v1/academics/behaviour-categories: the school's own list of what remarks are about */
const router = createRouter();

router.get("/", authorize(can.read), validate(rules.list), responds(out.categories), controller.list);
router.post("/", authorize(can.manage), validate(rules.create), responds(out.category), controller.create);
router.put("/order", authorize(can.manage), validate(rules.reorder), responds(out.categories), controller.reorder);
router.patch("/:categoryId", authorize(can.manage), validate(rules.update), responds(out.category), controller.update);
router.delete("/:categoryId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
