import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { uploadFile } from "../../../../common/http/upload.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { ANY_ALLOWED_TYPE } from "../../../files/shared/index.js";
import { myTicketController as controller } from "../controllers/myTicket.controller.js";
import { myTicketValidators as rules } from "../validators/ticket.validator.js";
import { ticketResponses as out } from "../validators/ticket.responses.js";

/* Anonymous raisers stay out of the logs (AUD-141): the access and request logs leave out the
   user id, role, IP and browser of an anonymous raise, of every request on one ticket of the
   raiser's (its id is in the path, and whether it is anonymous is not known before it is read,
   failures included), and of the list (it may hand over or use a follow-up token, and a
   logged time next to an updated ticket would say whose it is). The audit trail already
   skips their writes (the controller). */
export const hideRaiser = (req, res, next) => {
  /* Mounted at /tickets: req.path is "/" for the list and a raise, "/<ticketId>..." otherwise */
  const raise = req.path === "/" && req.method === "POST";
  if (!raise || req.body?.isAnonymous === true) res.locals.hideActor = true;
  next();
};

/* The raiser's own tickets, under one permission (`can`): employees at /api/v1/helpdesk/me,
   students and parents at /api/v1/me/helpdesk (portal/helpdesk). The ticket routes read the
   X-Helpdesk-Follow-Up header: the follow-up tokens of the anonymous tickets the caller holds,
   comma-separated (shared/utils/followUp.util.js). */
export const myTicketRoutes = (can, { staff = false } = {}) => {
  const router = createRouter();
  router.use("/tickets", hideRaiser);

  /* The categories the caller's role may raise in */
  router.get("/categories", authorize(can), responds(out.categories), controller.categories);
  /* Staff: the students a ticket may be about (a teacher's sections; others, anyone enrolled) */
  if (staff)
    router.get("/students", authorize(can), validate(rules.students), responds(out.students), controller.students);
  router.get("/tickets", authorize(can), validate(rules.list), responds(out.mine, { page: true }), controller.list);
  router.post("/tickets", authorize(can), validate(rules.raise), responds(out.myDetail), controller.raise);
  router.get("/tickets/:ticketId", authorize(can), validate(rules.getById), responds(out.myDetail), controller.getById);
  router.post(
    "/tickets/:ticketId/replies",
    authorize(can),
    validate(rules.reply),
    responds(out.myDetail),
    controller.reply
  );
  /* Within 7 days of the resolution */
  router.post(
    "/tickets/:ticketId/reopening",
    authorize(can),
    validate(rules.reopen),
    responds(out.myDetail, { status: 200 }),
    controller.reopen
  );
  router.post(
    "/tickets/:ticketId/rating",
    authorize(can),
    validate(rules.rate),
    responds(out.myDetail, { status: 200 }),
    controller.rate
  );
  router.post(
    "/tickets/:ticketId/withdrawal",
    authorize(can),
    validate(rules.withdraw),
    responds(out.myDetail, { status: 200 }),
    controller.withdraw
  );
  /* One file per upload: on the ticket, or on one of the caller's replies (form field messageId) */
  router.post(
    "/tickets/:ticketId/attachments",
    authorize(can),
    validate(rules.attachmentParams),
    uploadFile("file", { allowed: ANY_ALLOWED_TYPE }),
    validate(rules.attachmentBody),
    responds(out.attachment),
    controller.addAttachment
  );
  router.get(
    "/tickets/:ticketId/attachments/:fileId/download-url",
    authorize(can),
    validate(rules.attachment),
    responds(out.link),
    controller.attachmentUrl
  );

  return router;
};
