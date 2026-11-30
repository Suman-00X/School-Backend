import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { behaviourCategoryController as controller } from "../controllers/behaviourCategory.controller.js";
import { BEHAVIOUR_CATEGORY_PERMISSIONS as can } from "../permissions/behaviourRemark.permissions.js";
import { behaviourCategoryValidators as rules } from "../validators/behaviourRemark.validator.js";

/* /api/v1/academics/behaviour-categories: the school's own list of what remarks are about */
const router = createRouter();

router.get("/", authorize(can.read), validate(rules.list), controller.list);
router.post("/", authorize(can.manage), validate(rules.create), controller.create);
router.put("/order", authorize(can.manage), validate(rules.reorder), controller.reorder);
router.patch("/:categoryId", authorize(can.manage), validate(rules.update), controller.update);
router.delete("/:categoryId", authorize(can.manage), validate(rules.remove), controller.remove);

export default router;
