import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { classController as controller } from "../controllers/class.controller.js";
import { CLASS_PERMISSIONS as can } from "../permissions/class.permissions.js";
import { classValidators as rules } from "../validators/class.validator.js";
import { classResponses as out } from "../validators/class.responses.js";

/* /api/v1/academics/classes (shared across academic years) */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), responds(out.one), controller.create);
router.post("/bulk", authorize(can.create), validate(rules.createMany), responds(out.many), controller.createMany);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
/* The fixed levels and which of them the school has created */
router.get("/levels", authorize(can.read), responds(out.levels), controller.levels);
router.get("/:classId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:classId", authorize(can.update), validate(rules.update), responds(out.one), controller.update);
/* Only a record created by mistake that nothing uses yet (409 names what does) */
router.delete("/:classId", authorize(can.remove), validate(rules.getById), responds(out.removed), controller.remove);

export default router;
