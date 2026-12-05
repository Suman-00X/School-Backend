import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import { NOTIFICATION_TYPES } from "../../shared/constants/communication.constants.js";

/* What /api/v1/me/notifications and /api/v1/communication/messages answer (AUD-174) */

/* One message in the signed-in person's inbox */
export const Notification = named(
  "Notification",
  z.object({
    id: wire.objectId(),
    tenantId: wire.id(),
    userId: wire.id(),
    type: z.enum(NOTIFICATION_TYPES),
    title: z.string(),
    body: z.string(),
    data: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "Links for the app: studentId, invoiceId, examId, announcementId, ticketId… Absent when there are none"
      ),
    readAt: wire.dateTime().nullable(),
    createdAt: wire.dateTime()
  })
);

export const notificationResponses = {
  one: Notification,
  inbox: z.array(Notification),
  unread: named("NotificationUnreadCount", z.object({ unread: z.number().int() })),
  allRead: named("NotificationsMarkedRead", z.object({ updated: z.number().int() })),
  sent: named(
    "CommunicationMessageSent",
    z.object({ recipients: z.number().int().describe("How many people were notified") })
  )
};
