import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { parentController as controller } from "../controllers/parent.controller.js";
import { PARENT_PERMISSIONS as can } from "../permissions/parent.permissions.js";
import { parentValidators as rules } from "../validators/parent.validator.js";
import { parentResponses as out } from "../validators/parent.responses.js";

/* /api/v1/users/parents */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:parentId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:parentId", authorize(can.update), validate(rules.update), responds(out.profile), controller.update);

export default router;
