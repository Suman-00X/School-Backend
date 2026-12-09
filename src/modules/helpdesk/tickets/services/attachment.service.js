import { eq } from "drizzle-orm";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { fileService } from "../../../files/documents/index.js";
import {
  ACTIVE_STATUSES,
  MAX_MESSAGE_ATTACHMENTS,
  MAX_TICKET_ATTACHMENTS
} from "../../shared/constants/helpdesk.constants.js";
import { helpdeskTicketMessages as messages } from "../models/ticket.schema.js";
import { messageRepository } from "../repositories/ticket.repository.js";
import { queueService } from "./queue.service.js";
import { ticketService } from "./ticket.service.js";
import { OWNER } from "./ticketView.service.js";

/* Files on a ticket: the raiser's own (on the ticket itself, e.g. a receipt), or on a reply
   by its author (one file per upload, several per reply). A file on an internal note is never
   reachable by the raiser. Who uploaded a file is never returned. */

const fileView = ({ id, fileName, contentType, size, createdAt }) => ({ id, fileName, contentType, size, createdAt });

/* An anonymous raiser's files are stored without their uploader (AUD-141) */
const add = async (ctx, ticket, messageId, file, { byRaiser }) => {
  const anonymous = byRaiser && ticket.isAnonymous;
  if (byRaiser && !ACTIVE_STATUSES.includes(ticket.status)) {
    throw conflict("Files can be added while the ticket is still open");
  }
  fileService.check(file, "ATTACHMENT");

  if (!messageId) {
    if (!byRaiser)
      throw unprocessable("Attach the file to one of your replies: send the reply, then add the file to it");
    const existing = await fileService.forOwner(ctx, OWNER.TICKET, ticket.id);
    if (existing.length >= MAX_TICKET_ATTACHMENTS) {
      throw unprocessable(`A ticket can have at most ${MAX_TICKET_ATTACHMENTS} files of its own`);
    }
    return fileView(
      await fileService.store(ctx, file, {
        ownerType: OWNER.TICKET,
        ownerId: ticket.id,
        category: "ATTACHMENT",
        anonymous
      })
    );
  }

  /* The raiser's own replies (an anonymous raiser's have no author: the ticket is theirs), or
     the handler's */
  const message = await messageRepository.findOne(
    ctx.tenantId,
    [
      eq(messages.id, messageId),
      eq(messages.ticketId, ticket.id),
      !byRaiser && eq(messages.authorId, ctx.userId),
      eq(messages.byRaiser, byRaiser)
    ].filter(Boolean)
  );
  if (!message) throw notFound("Reply");
  const existing = await fileService.forOwner(ctx, OWNER.MESSAGE, message.id);
  if (existing.length >= MAX_MESSAGE_ATTACHMENTS) {
    throw unprocessable(`A reply can have at most ${MAX_MESSAGE_ATTACHMENTS} files`);
  }
  return fileView(
    await fileService.store(ctx, file, {
      ownerType: OWNER.MESSAGE,
      ownerId: message.id,
      category: "ATTACHMENT",
      anonymous
    })
  );
};

/* A file of this ticket the caller may see -> its owner, or 404 */
const ownerOf = async (ctx, ticket, fileId, { forRaiser }) => {
  const file = await fileService.getById(ctx, fileId, { ownerTypes: [OWNER.TICKET, OWNER.MESSAGE] });
  if (file.ownerType === OWNER.TICKET && file.ownerId === ticket.id)
    return { ownerType: OWNER.TICKET, ownerId: ticket.id };
  if (file.ownerType === OWNER.MESSAGE) {
    const message = await messageRepository.findOne(
      ctx.tenantId,
      [
        eq(messages.id, file.ownerId),
        eq(messages.ticketId, ticket.id),
        forRaiser && eq(messages.isInternal, false)
      ].filter(Boolean)
    );
    if (message) return { ownerType: OWNER.MESSAGE, ownerId: message.id };
  }
  throw notFound("File");
};

export const attachmentService = {
  /* -> { attachment, isAnonymous } (the controller keeps an anonymous raiser out of the audit trail) */
  addOwn: async (ctx, ticketId, { messageId }, file) => {
    const ticket = await ticketService.loadOwn(ctx, ticketId);
    return { attachment: await add(ctx, ticket, messageId, file, { byRaiser: true }), isAnonymous: ticket.isAnonymous };
  },

  addAsHandler: async (ctx, ticketId, { messageId }, file) =>
    add(ctx, await queueService.loadVisible(ctx, ticketId), messageId, file, { byRaiser: false }),

  ownUrl: async (ctx, ticketId, fileId) => {
    const ticket = await ticketService.loadOwn(ctx, ticketId);
    return fileService.downloadUrl(ctx, fileId, await ownerOf(ctx, ticket, fileId, { forRaiser: true }));
  },

  handlerUrl: async (ctx, ticketId, fileId) => {
    const ticket = await queueService.loadVisible(ctx, ticketId);
    return fileService.downloadUrl(ctx, fileId, await ownerOf(ctx, ticket, fileId, { forRaiser: false }));
  }
};
