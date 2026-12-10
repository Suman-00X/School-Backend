import { created, ok, paginated } from "../../../../common/http/responses.js";
import { AppError, ERROR_CODES, unprocessable } from "../../../../common/http/errors.js";
import { messages } from "../../shared/templates/messages.js";
import { recipients } from "../../shared/services/recipients.service.js";
import { notificationService } from "../services/notification.service.js";
import { plural } from "../../../../common/utils/format.util.js";

export const notificationController = {
  send: async (req, res) => {
    const { userIds, studentIds, includeParents, title, body, channels } = req.body;
    /* SMS and WhatsApp carry the registered "new message" template, pointing to the app */
    const problem = await notificationService.channelProblem(req.context, { type: "MESSAGE", channels });
    if (problem) throw unprocessable(problem);
    /* Unknown or deactivated recipients are refused (422, the ids in details), never dropped
       with a success that reached nobody (AUD-140) */
    const unknown = await recipients.unknown(req.context, { userIds, studentIds });
    if (unknown.userIds.length || unknown.studentIds.length) {
      const named = [
        unknown.userIds.length && plural(unknown.userIds.length, "person", "people"),
        unknown.studentIds.length && plural(unknown.studentIds.length, "student")
      ].filter(Boolean);
      const one = unknown.userIds.length + unknown.studentIds.length === 1;
      throw new AppError(
        422,
        ERROR_CODES.UNPROCESSABLE_ENTITY,
        `Nothing was sent: ${named.join(" and ")} could not be found or no longer ${one ? "has an account" : "have accounts"}`,
        [
          ...unknown.userIds.map(id => ({
            location: "body",
            field: "userIds",
            message: `${id} is not an active account`
          })),
          ...unknown.studentIds.map(id => ({
            location: "body",
            field: "studentIds",
            message: `${id} is not a student`
          }))
        ]
      );
    }
    const resolved = [
      ...userIds,
      ...(await recipients.forStudents(req.context, studentIds, { students: true, parents: includeParents }))
    ];
    const sent = await notificationService.notify(req.context, {
      userIds: resolved,
      type: "MESSAGE",
      title,
      body,
      ...messages.staffMessageTemplate("MESSAGE", title),
      channels,
      data: { sentBy: req.context.userId }
    });
    if (!sent) throw unprocessable("Nothing was sent: these people have no account to send to");
    return created(res, { recipients: sent }, `Message sent to ${plural(sent, "recipient")}`);
  },

  inbox: async (req, res) =>
    paginated(res, await notificationService.inbox(req.context, req.query), "Notifications retrieved successfully"),

  unreadCount: async (req, res) =>
    ok(res, await notificationService.unreadCount(req.context), "Unread count retrieved successfully"),

  markRead: async (req, res) =>
    ok(
      res,
      await notificationService.markRead(req.context, req.params.notificationId, req.body.read),
      req.body.read ? "Marked as read" : "Marked as unread"
    ),

  markAllRead: async (req, res) => {
    const result = await notificationService.markAllRead(req.context);
    return ok(res, result, `${plural(result.updated, "notification")} marked as read`);
  }
};
