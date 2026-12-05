import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { announcementController as controller } from "../controllers/announcement.controller.js";
import { ANNOUNCEMENT_PERMISSIONS as can } from "../permissions/announcement.permissions.js";
import { announcementValidators as rules } from "../validators/announcement.validator.js";
import { announcementResponses as out } from "../validators/announcement.responses.js";

/* /api/v1/communication/announcements */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:announcementId", authorize(can.read), validate(rules.getById), responds(out.detail), controller.getById);
router.patch("/:announcementId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete(
  "/:announcementId",
  authorize(can.manage),
  validate(rules.remove),
  responds(out.removed),
  controller.remove
);
router.post(
  "/:announcementId/publication",
  authorize(can.manage),
  validate(rules.publish),
  responds(out.one, { status: 200 }),
  controller.publish
);

export default router;
