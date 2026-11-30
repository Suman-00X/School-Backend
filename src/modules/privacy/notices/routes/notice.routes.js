import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { noticeController as controller } from "../controllers/notice.controller.js";
import { NOTICE_PERMISSIONS as can } from "../permissions/notice.permissions.js";
import { noticeValidators as rules } from "../validators/notice.validator.js";

/* /api/v1/privacy/notices: the school's privacy notice, as drafts and published versions */
const router = createRouter();

router.get("/", authorize(can.read), controller.list);
router.get("/template", authorize(can.read), controller.template);
router.post("/", authorize(can.manage), validate(rules.create), controller.create);
router.get("/:noticeId", authorize(can.read), validate(rules.getById), controller.getById);
router.patch("/:noticeId", authorize(can.manage), validate(rules.update), controller.update);
router.delete("/:noticeId", authorize(can.manage), validate(rules.remove), controller.remove);
router.post("/:noticeId/publication", authorize(can.manage), validate(rules.publish), controller.publish);

export default router;
