import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { categoryController as controller } from "../controllers/category.controller.js";
import { CATEGORY_PERMISSIONS as can } from "../permissions/category.permissions.js";
import { categoryValidators as rules } from "../validators/category.validator.js";
import { categoryResponses as out } from "../validators/category.responses.js";

/* /api/v1/inventory/categories */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:categoryId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:categoryId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete("/:categoryId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
