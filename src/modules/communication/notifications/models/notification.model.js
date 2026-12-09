import mongoose from "mongoose";
import { tenantModel } from "../../../../common/database/mongo.js";
import { CHANNELS, DELIVERY_STATUSES, NOTIFICATION_TYPES } from "../../shared/constants/communication.constants.js";

/* One message to one person, with its delivery state per channel */
const notificationSchema = new mongoose.Schema(
  {
    tenantId: { type: String, required: true },
    userId: { type: String, required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true },
    body: { type: String, required: true },
    /* Short text (older notifications; SMS and WhatsApp now send `template`) */
    sms: { type: String },
    /* The registered template SMS and WhatsApp send (AUD-033): { key, variables } */
    template: { type: Object },
    /* The outbound channels are a fallback order (the school's route for this type): each is
       tried only if the ones before it were not delivered */
    fallback: { type: Boolean },
    /* Links for the app: { studentId, invoiceId, examId, announcementId… } */
    data: { type: Object, default: {} },
    deliveries: [
      {
        _id: false,
        channel: { type: String, enum: CHANNELS },
        status: { type: String, enum: DELIVERY_STATUSES, default: "PENDING" },
        error: String,
        sentAt: Date,
        /* The provider's message id and the last status it reported (AUD-033) */
        provider: String,
        providerMessageId: String,
        statusAt: Date
      }
    ],
    readAt: { type: Date, default: null },
    /* "ANNOUNCEMENT:<announcementId>:<userId>" for a notice a person gets at most once
       (AUD-056): unique, so a fan-out that runs twice cannot notify anyone twice */
    onceKey: { type: String }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

/* Inbox (newest first) and unread count */
notificationSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });
notificationSchema.index({ tenantId: 1, userId: 1, readAt: 1 });
/* An announcement's delivery report and its fan-out's "already notified" check (AUD-086) */
notificationSchema.index({ tenantId: 1, type: 1, "data.announcementId": 1 });
/* At most once per onceKey (only notifications that have one) */
notificationSchema.index(
  { tenantId: 1, onceKey: 1 },
  { unique: true, partialFilterExpression: { onceKey: { $type: "string" } } }
);

export const Notification = tenantModel("Notification", notificationSchema);
