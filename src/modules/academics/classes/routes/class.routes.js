import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { classController as controller } from "../controllers/class.controller.js";
import { CLASS_PERMISSIONS as can } from "../permissions/class.permissions.js";
import { classValidators as rules } from "../validators/class.validator.js";

/* /api/v1/academics/classes (shared across academic years) */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), controller.create);
router.post("/bulk", authorize(can.create), validate(rules.createMany), controller.createMany);
router.get("/", authorize(can.read), validate(rules.list), controller.list);
/* The fixed levels and which of them the school has created */
router.get("/levels", authorize(can.read), controller.levels);
router.get("/:classId", authorize(can.read), validate(rules.getById), controller.getById);
router.patch("/:classId", authorize(can.update), validate(rules.update), controller.update);
/* Only a record created by mistake that nothing uses yet (409 names what does) */
router.delete("/:classId", authorize(can.remove), validate(rules.getById), controller.remove);

export default router;
