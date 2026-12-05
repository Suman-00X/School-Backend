import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { categoryController as controller } from "../controllers/category.controller.js";
import { CATEGORY_PERMISSIONS as can } from "../permissions/category.permissions.js";
import { categoryValidators as rules } from "../validators/category.validator.js";

/* /api/v1/helpdesk/categories: what tickets are about, who raises and who handles them */
const router = createRouter();

router.get("/", authorize(can.read), controller.list);
/* Creating: helpdesk managers and administrators; removing (below): administrators only */
router.post("/", authorize(can.create), validate(rules.create), controller.create);
/* For the handler picker: the school's active employees */
router.get("/handler-options", authorize(can.manage), controller.handlerOptions);
router.put("/order", authorize(can.manage), validate(rules.reorder), controller.reorder);
router.get("/:categoryId", authorize(can.read), validate(rules.getById), controller.getById);
router.patch("/:categoryId", authorize(can.manage), validate(rules.update), controller.update);
router.delete("/:categoryId", authorize(can.remove), validate(rules.remove), controller.remove);

export default router;
