import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { uploadFile } from "../../../../common/http/upload.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { ANY_ALLOWED_TYPE } from "../../../files/shared/constants/file.constants.js";
import { ticketController as controller } from "../controllers/ticket.controller.js";
import { TICKET_PERMISSIONS as can } from "../permissions/ticket.permissions.js";
import { ticketValidators as rules } from "../validators/ticket.validator.js";

/* /api/v1/helpdesk/tickets: the handlers' queue. Handlers see the categories they handle
   (and tickets assigned to them); the principal and admins see every ticket. */
const router = createRouter();

router.get("/", authorize(can.handle), validate(rules.list), controller.list);
router.get("/:ticketId", authorize(can.handle), validate(rules.getById), controller.getById);
/* Priority and type */
router.patch("/:ticketId", authorize(can.handle), validate(rules.update), controller.update);
/* { assigneeId } a handler of the category ("assign to me": one's own id), or null */
router.put("/:ticketId/assignment", authorize(can.handle), validate(rules.assign), controller.assign);
router.post("/:ticketId/transfer", authorize(can.handle), validate(rules.transfer), controller.transfer);
router.put("/:ticketId/status", authorize(can.handle), validate(rules.setStatus), controller.setStatus);
/* A public reply, or { internal: true } for a note the raiser never sees */
router.post("/:ticketId/replies", authorize(can.handle), validate(rules.reply), controller.reply);
/* One file per upload, on one of the caller's replies (form field messageId) */
router.post(
  "/:ticketId/attachments",
  authorize(can.handle),
  validate(rules.attachmentParams),
  uploadFile("file", { allowed: ANY_ALLOWED_TYPE }),
  validate(rules.attachmentBody),
  controller.addAttachment
);
router.get(
  "/:ticketId/attachments/:fileId/download-url",
  authorize(can.handle),
  validate(rules.attachment),
  controller.attachmentUrl
);

export default router;
