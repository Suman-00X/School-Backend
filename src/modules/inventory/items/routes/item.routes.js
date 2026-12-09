import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { itemController as controller } from "../controllers/item.controller.js";
import { ITEM_PERMISSIONS as can } from "../permissions/item.permissions.js";
import { itemValidators as rules } from "../validators/item.validator.js";
import { itemResponses as out } from "../validators/item.responses.js";

/* /api/v1/inventory/items */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:itemId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:itemId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete("/:itemId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
