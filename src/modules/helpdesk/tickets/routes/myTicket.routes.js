import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { uploadFile } from "../../../../common/http/upload.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { ANY_ALLOWED_TYPE } from "../../../files/shared/constants/file.constants.js";
import { myTicketController as controller } from "../controllers/myTicket.controller.js";
import { myTicketValidators as rules } from "../validators/ticket.validator.js";

/* The raiser's own tickets, under one permission (`can`): employees at /api/v1/helpdesk/me,
   students and parents at /api/v1/me/helpdesk (portal/helpdesk) */
export const myTicketRoutes = (can, { staff = false } = {}) => {
  const router = createRouter();

  /* The categories the caller's role may raise in */
  router.get("/categories", authorize(can), controller.categories);
  /* Staff: the students a ticket may be about (a teacher's sections; others, anyone enrolled) */
  if (staff) router.get("/students", authorize(can), validate(rules.students), controller.students);
  router.get("/tickets", authorize(can), validate(rules.list), controller.list);
  router.post("/tickets", authorize(can), validate(rules.raise), controller.raise);
  router.get("/tickets/:ticketId", authorize(can), validate(rules.getById), controller.getById);
  router.post("/tickets/:ticketId/replies", authorize(can), validate(rules.reply), controller.reply);
  /* Within 7 days of the resolution */
  router.post("/tickets/:ticketId/reopening", authorize(can), validate(rules.reopen), controller.reopen);
  router.post("/tickets/:ticketId/rating", authorize(can), validate(rules.rate), controller.rate);
  router.post("/tickets/:ticketId/withdrawal", authorize(can), validate(rules.withdraw), controller.withdraw);
  /* One file per upload: on the ticket, or on one of the caller's replies (form field messageId) */
  router.post(
    "/tickets/:ticketId/attachments",
    authorize(can),
    validate(rules.attachmentParams),
    uploadFile("file", { allowed: ANY_ALLOWED_TYPE }),
    validate(rules.attachmentBody),
    controller.addAttachment
  );
  router.get(
    "/tickets/:ticketId/attachments/:fileId/download-url",
    authorize(can),
    validate(rules.attachment),
    controller.attachmentUrl
  );

  return router;
};
