import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { uploadFile } from "../../../../common/http/upload.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { fileController as controller } from "../controllers/file.controller.js";
import { FILE_PERMISSIONS as can } from "../permissions/file.permissions.js";
import { fileValidators as rules } from "../validators/file.validator.js";
import { ANY_ALLOWED_TYPE } from "../../shared/constants/file.constants.js";
import { fileResponses as out } from "../validators/file.responses.js";

/* /api/v1/files: student and staff records, general documents.
   Other modules attach files through fileService with their own access rules. */
const router = createRouter();

router.post(
  "/",
  authorize(can.upload),
  uploadFile("file", { allowed: ANY_ALLOWED_TYPE }),
  validate(rules.upload),
  responds(out.one),
  controller.upload
);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:fileId", authorize(can.read), validate(rules.byId), responds(out.one), controller.getById);
router.get(
  "/:fileId/download-url",
  authorize(can.read),
  validate(rules.byId),
  responds(out.downloadLink),
  controller.downloadUrl
);
router.patch("/:fileId", authorize(can.upload), validate(rules.update), responds(out.one), controller.update);
router.delete("/:fileId", authorize(can.remove), validate(rules.byId), responds(out.removed), controller.remove);

export default router;
