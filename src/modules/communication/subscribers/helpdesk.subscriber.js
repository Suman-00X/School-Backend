import { subscribe } from "../../../common/events/events.js";
import { categoryService } from "../../helpdesk/categories/index.js";
import {
  HELPDESK_TICKET_ASSIGNED,
  HELPDESK_TICKET_RAISED,
  HELPDESK_TICKET_REOPENED,
  HELPDESK_TICKET_REPLIED,
  HELPDESK_TICKET_STATUS_CHANGED,
  HELPDESK_TICKET_TRANSFERRED,
  HELPDESK_TICKET_WITHDRAWN,
  ticketService
} from "../../helpdesk/tickets/index.js";
import { REOPEN_WINDOW_DAYS, TICKET_TYPE_LABELS } from "../../helpdesk/shared/index.js";
import { HELPDESK_MANAGERS } from "../../helpdesk/shared/index.js";
import { accountService } from "../../users/accounts/index.js";
import { notificationService } from "../notifications/index.js";
import { messages } from "../shared/templates/messages.js";
import { fullName } from "../../../common/utils/format.util.js";

/* Helpdesk notices (in-app). Handlers are never told who raised an anonymous ticket: no name
   in the text, no raiser id in the data. The raiser is never notified of their own actions,
   and the raiser of an anonymous ticket is not notified at all: the ticket stores no raiser
   (AUD-141), and a notice would link them to it. */

const nameOrSomeone = person => fullName(person) || "Someone";
const ROLE_WORDS = { PARENT: "parent", STUDENT: "student", TEACHER: "teacher" };
const raiserName = ticket =>
  ticket.isAnonymous || !ticket.raiser
    ? null
    : `${nameOrSomeone(ticket.raiser)} (${ROLE_WORDS[ticket.raiser.role] ?? "staff"})`;

/* The category's handlers, else the helpdesk managers and admins (so no ticket goes unseen) */
const handlersOrManagers = async (ctx, categoryId) => {
  const handlers = await categoryService.handlersOf(ctx, categoryId);
  if (handlers.length) return handlers.map(h => h.id);
  return (await accountService.findByRoles(ctx, HELPDESK_MANAGERS)).map(u => u.id);
};

/* Whoever works it: the assignee, else the category's handlers */
const workersOf = async (ctx, ticket) =>
  ticket.assigneeId ? [ticket.assigneeId] : handlersOrManagers(ctx, ticket.categoryId);

const send = (ctx, ticket, userIds, message) =>
  notificationService.notify(ctx, {
    userIds: userIds.filter(userId => userId !== ticket.raisedBy),
    type: "HELPDESK",
    ...message,
    data: { ticketId: ticket.id, ticketNumber: ticket.ticketNumber }
  });

const toRaiser = (ctx, ticket, message) =>
  ticket.raisedBy &&
  !ticket.isAnonymous &&
  notificationService.notify(ctx, {
    userIds: [ticket.raisedBy],
    type: "HELPDESK",
    ...message,
    data: { ticketId: ticket.id, ticketNumber: ticket.ticketNumber, raisedByMe: true }
  });

const load = async (tenantId, ticketId) => {
  const ctx = { tenantId, role: "SYSTEM" };
  return { ctx, ticket: await ticketService.findById(ctx, ticketId) };
};

/* A new ticket -> the category's handlers */
subscribe(HELPDESK_TICKET_RAISED, "communication.helpdeskTicketRaised", async ({ tenantId, ticketId }) => {
  const { ctx, ticket } = await load(tenantId, ticketId);
  if (!ticket) return;
  await send(
    ctx,
    ticket,
    await handlersOrManagers(ctx, ticket.categoryId),
    messages.helpdeskTicketRaised({
      ticketNumber: ticket.ticketNumber,
      subject: ticket.subject,
      typeLabel: TICKET_TYPE_LABELS[ticket.type],
      categoryName: ticket.category.name,
      raiserName: raiserName(ticket)
    })
  );
});

/* Assigned by someone else -> the assignee */
subscribe(
  HELPDESK_TICKET_ASSIGNED,
  "communication.helpdeskTicketAssigned",
  async ({ tenantId, ticketId, assigneeId }) => {
    const { ctx, ticket } = await load(tenantId, ticketId);
    if (!ticket || ticket.assigneeId !== assigneeId) return;
    await send(
      ctx,
      ticket,
      [assigneeId],
      messages.helpdeskTicketAssigned({
        ticketNumber: ticket.ticketNumber,
        subject: ticket.subject,
        categoryName: ticket.category.name
      })
    );
  }
);

/* Moved to another category -> its handlers (or the assignee who handles both) */
subscribe(
  HELPDESK_TICKET_TRANSFERRED,
  "communication.helpdeskTicketTransferred",
  async ({ tenantId, ticketId, fromCategoryId }) => {
    const { ctx, ticket } = await load(tenantId, ticketId);
    if (!ticket) return;
    const from = await categoryService.findById(ctx, fromCategoryId);
    await send(
      ctx,
      ticket,
      await workersOf(ctx, ticket),
      messages.helpdeskTicketTransferred({
        ticketNumber: ticket.ticketNumber,
        subject: ticket.subject,
        from: from?.name ?? "another category",
        to: ticket.category.name
      })
    );
  }
);

/* A public reply: by a handler -> the raiser; by the raiser -> the assignee (or handlers) */
subscribe(HELPDESK_TICKET_REPLIED, "communication.helpdeskTicketReplied", async ({ tenantId, ticketId, messageId }) => {
  const { ctx, ticket } = await load(tenantId, ticketId);
  const message = ticket && (await ticketService.findMessage(ctx, messageId));
  if (!message || message.isInternal) return;
  if (message.byRaiser) {
    await send(
      ctx,
      ticket,
      await workersOf(ctx, ticket),
      messages.helpdeskReplyFromRaiser({
        ticketNumber: ticket.ticketNumber,
        subject: ticket.subject,
        raiserName: raiserName(ticket)
      })
    );
    return;
  }
  if (!message.authorId || message.authorId === ticket.raisedBy) return;
  const [author] = await accountService.findAnyByIds(ctx, [message.authorId]);
  await toRaiser(
    ctx,
    ticket,
    messages.helpdeskReplyToRaiser({
      ticketNumber: ticket.ticketNumber,
      subject: ticket.subject,
      authorName: nameOrSomeone(author)
    })
  );
});

/* A handler moved it on (in progress, on hold, resolved, closed) -> the raiser */
subscribe(
  HELPDESK_TICKET_STATUS_CHANGED,
  "communication.helpdeskStatusChanged",
  async ({ tenantId, ticketId, eventId }) => {
    const { ctx, ticket } = await load(tenantId, ticketId);
    const change = ticket && (await ticketService.findEvent(ctx, eventId));
    /* Moved on again since: only the latest status is worth a notice */
    if (!change || ticket.status !== change.details.to || change.actorId === ticket.raisedBy) return;
    const message = messages.helpdeskStatusChanged({
      ticketNumber: ticket.ticketNumber,
      subject: ticket.subject,
      status: change.details.to,
      note: change.details.note,
      reopenDays: REOPEN_WINDOW_DAYS
    });
    if (message) await toRaiser(ctx, ticket, message);
  }
);

/* The raiser reopened it -> the assignee (or handlers) */
subscribe(HELPDESK_TICKET_REOPENED, "communication.helpdeskTicketReopened", async ({ tenantId, ticketId }) => {
  const { ctx, ticket } = await load(tenantId, ticketId);
  if (!ticket) return;
  await send(
    ctx,
    ticket,
    await workersOf(ctx, ticket),
    messages.helpdeskTicketReopened({
      ticketNumber: ticket.ticketNumber,
      subject: ticket.subject,
      raiserName: raiserName(ticket)
    })
  );
});

/* The raiser withdrew it -> the assignee, if anyone was on it */
subscribe(HELPDESK_TICKET_WITHDRAWN, "communication.helpdeskTicketWithdrawn", async ({ tenantId, ticketId }) => {
  const { ctx, ticket } = await load(tenantId, ticketId);
  if (!ticket?.assigneeId) return;
  await send(
    ctx,
    ticket,
    [ticket.assigneeId],
    messages.helpdeskTicketWithdrawn({
      ticketNumber: ticket.ticketNumber,
      subject: ticket.subject,
      raiserName: raiserName(ticket)
    })
  );
});
