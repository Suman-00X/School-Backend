import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import {
  ANNOUNCEMENT_STATUSES,
  AUDIENCE_ROLES,
  CHANNELS,
  DELIVERY_STATUSES
} from "../../shared/constants/communication.constants.js";

/* What /api/v1/communication/announcements answers (AUD-174) */

/* Per channel: how many notifications are in each delivery state */
export const AnnouncementDelivery = named(
  "AnnouncementDelivery",
  z.object({
    recipients: z.number().int(),
    channels: z.partialRecord(z.enum(CHANNELS), z.record(z.enum(DELIVERY_STATUSES), z.number().int()))
  })
);

export const Announcement = named(
  "Announcement",
  z.object({
    id: wire.objectId(),
    tenantId: wire.id(),
    title: z.string(),
    body: z.string(),
    audience: z.object({
      roles: z.array(z.enum(AUDIENCE_ROLES)),
      /* Narrow student and parent recipients to classes or sections */
      classIds: z.array(z.string()),
      sectionIds: z.array(z.string())
    }),
    channels: z.array(z.enum(CHANNELS)),
    status: z.enum(ANNOUNCEMENT_STATUSES),
    /* Set once published or scheduled */
    publishAt: wire.dateTime().nullable().optional(),
    publishedAt: wire.dateTime().optional(),
    /* Known after the fan-out */
    recipientCount: z.number().int(),
    /* The author's user id */
    createdBy: wire.id(),
    createdAt: wire.dateTime(),
    updatedAt: wire.dateTime()
  })
);

export const announcementResponses = {
  one: Announcement,
  /* GET by id: a published one carries its delivery report */
  detail: named("AnnouncementDetail", Announcement.extend({ delivery: AnnouncementDelivery.optional() })),
  many: z.array(Announcement),
  removed: z.null()
};
