import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { uploadFile } from "../../../../common/http/upload.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../../academics/academic-years/index.js";
import { ANY_ALLOWED_TYPE } from "../../../files/shared/index.js";
import { currentYearOnly } from "../../shared/middlewares/currentYearOnly.middleware.js";
import { portalHomeworkController as controller } from "../controllers/homework.controller.js";
import { PORTAL_HOMEWORK_PERMISSIONS as can } from "../permissions/homework.permissions.js";
import { portalHomeworkValidators as rules } from "../validators/homework.validator.js";
import { homeworkResponses as out } from "../../../academics/homework/index.js";

/* /api/v1/me: homework of the signed-in student or a parent's children */
const router = createRouter();

router.get(
  "/students/:studentId/homework",
  authorize(can.read),
  validate(rules.list),
  inYear,
  responds(out.myMany, { page: true }),
  controller.list
);
router.get(
  "/students/:studentId/homework/:homeworkId",
  authorize(can.read),
  validate(rules.detail),
  responds(out.myDetail),
  controller.detail
);
router.get(
  "/students/:studentId/homework/:homeworkId/attachments/:fileId/download-url",
  authorize(can.read),
  validate(rules.attachment),
  responds(out.downloadLink),
  controller.attachmentUrl
);

/* multipart: optional "file" plus optional "content" text */
router.post(
  "/homework/:homeworkId/submission",
  authorize(can.submit),
  /* Before the upload: nothing is stored for a refused write */
  currentYearOnly,
  uploadFile("file", { allowed: ANY_ALLOWED_TYPE, optional: true }),
  validate(rules.submit),
  responds(out.mySubmission, {
    status: [201, 200],
    description: "The submission: 201 the first time, 200 when submitted again"
  }),
  controller.submit
);

export default router;
