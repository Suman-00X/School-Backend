import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { roomController as controller } from "../controllers/room.controller.js";
import { ROOM_PERMISSIONS as can } from "../permissions/room.permissions.js";
import { roomValidators as rules } from "../validators/room.validator.js";
import { roomResponses as out } from "../validators/room.responses.js";

/* /api/v1/hostel/rooms */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:roomId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:roomId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete("/:roomId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

export default router;
