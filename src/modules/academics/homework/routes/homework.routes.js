import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { uploadFile } from "../../../../common/http/upload.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { ANY_ALLOWED_TYPE } from "../../../files/shared/index.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { homeworkController as controller } from "../controllers/homework.controller.js";
import { HOMEWORK_PERMISSIONS as can } from "../permissions/homework.permissions.js";
import { homeworkValidators as rules } from "../validators/homework.validator.js";
import { homeworkResponses as out } from "../validators/homework.responses.js";

/* /api/v1/academics/homework */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), inYear, responds(out.many, { page: true }), controller.list);
router.get("/:homeworkId", authorize(can.read), validate(rules.getById), responds(out.detail), controller.getById);
router.patch("/:homeworkId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete("/:homeworkId", authorize(can.manage), validate(rules.getById), responds(out.removed), controller.remove);

router.post(
  "/:homeworkId/attachments",
  authorize(can.manage),
  validate(rules.getById),
  uploadFile("file", { allowed: ANY_ALLOWED_TYPE }),
  responds(out.attachment),
  controller.addAttachment
);
router.get(
  "/:homeworkId/attachments/:fileId/download-url",
  authorize(can.read),
  validate(rules.attachment),
  responds(out.downloadLink),
  controller.attachmentUrl
);
router.delete(
  "/:homeworkId/attachments/:fileId",
  authorize(can.manage),
  validate(rules.attachment),
  responds(out.removed),
  controller.removeAttachment
);

router.get(
  "/:homeworkId/submissions",
  authorize(can.read),
  validate(rules.submissions),
  responds(out.submissions),
  controller.submissions
);
router.post(
  "/:homeworkId/submissions/:submissionId/grading",
  authorize(can.grade),
  validate(rules.grade),
  responds(out.graded, { status: 200 }),
  controller.grade
);
router.get(
  "/:homeworkId/submissions/:submissionId/attachments/:fileId/download-url",
  authorize(can.read),
  validate(rules.submissionAttachment),
  responds(out.downloadLink),
  controller.submissionAttachmentUrl
);

export default router;
