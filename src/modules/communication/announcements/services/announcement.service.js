import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { enqueue } from "../../../../common/jobs/queue.js";
import { logger } from "../../../../common/logging/logger.js";
import { notificationService } from "../../notifications/index.js";
import { FANOUT_BATCH } from "../../shared/constants/communication.constants.js";
import { recipients } from "../../shared/services/recipients.service.js";
import { messages } from "../../shared/templates/messages.js";
import { announcementRepository } from "../repositories/announcement.repository.js";

export const FANOUT_JOB = "communication.publishAnnouncement";
/* Clocks of the API, the worker and Redis may differ a little */
const EARLY_TOLERANCE_MS = 5_000;

const load = async (ctx, announcementId) => {
  const announcement = await announcementRepository.findById(ctx.tenantId, announcementId);
  if (!announcement) throw notFound("Announcement");
  return announcement;
};

/* Sent, or being sent: a fan-out has claimed it */
const isSent = announcement => announcement.status === "PUBLISHED" || Boolean(announcement.fanOutOf);

const assertEditable = announcement => {
  if (announcement.status === "PUBLISHED") throw conflict("A published announcement cannot be changed");
  if (announcement.fanOutOf) throw conflict("This announcement is being sent and can no longer be changed");
};

/* Publishing "now" while it is already due (scheduled for now or earlier), being sent, or
   sent: nothing to do (a double click, a retried request) */
const alreadyGoing = (announcement, publishAt) =>
  !publishAt &&
  (isSent(announcement) ||
    (announcement.status === "SCHEDULED" && new Date(announcement.publishAt).getTime() <= Date.now()));

/* SMS and WhatsApp carry a registered template only (AUD-033): an announcement picking either
   while its template cannot be used is refused (422), not sent and skipped for everyone */
const assertChannelsUsable = async (ctx, channels) => {
  if (!channels) return;
  const problem = await notificationService.channelProblem(ctx, { type: "ANNOUNCEMENT", channels });
  if (problem) throw unprocessable(problem);
};

export const announcementService = {
  create: async (ctx, data) => {
    await assertChannelsUsable(ctx, data.channels);
    return announcementRepository.create(ctx.tenantId, { ...data, status: "DRAFT", createdBy: ctx.userId });
  },

  list: (ctx, { page, limit, status }) =>
    announcementRepository.list(ctx.tenantId, { page, limit, filter: status ? { status } : {} }),

  getById: async (ctx, announcementId) => {
    const announcement = await load(ctx, announcementId);
    if (announcement.status !== "PUBLISHED") return announcement;
    const delivery = await notificationService.deliveryReport(ctx, {
      type: "ANNOUNCEMENT",
      "data.announcementId": announcementId
    });
    return { ...announcement, delivery };
  },

  update: async (ctx, announcementId, data) => {
    assertEditable(await load(ctx, announcementId));
    await assertChannelsUsable(ctx, data.channels);
    return announcementRepository.update(ctx.tenantId, announcementId, data);
  },

  remove: async (ctx, announcementId) => {
    assertEditable(await load(ctx, announcementId));
    return announcementRepository.remove(ctx.tenantId, announcementId);
  },

  /* Publish now, or schedule for publishAt. Idempotent (AUD-056): publishing again while it
     is due, being sent or sent changes nothing and sends nothing twice. The change of state is
     conditional on the state read, so of two requests at once only one schedules it. */
  publish: async (ctx, announcementId, { publishAt }) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await load(ctx, announcementId);
      if (alreadyGoing(current, publishAt)) return current;
      assertEditable(current);
      await assertChannelsUsable(ctx, current.channels);

      const when = publishAt ? new Date(publishAt) : new Date();
      const updated = await announcementRepository.transition(
        ctx.tenantId,
        announcementId,
        { status: current.status, publishAt: current.publishAt ?? null, fanOutOf: null },
        { status: "SCHEDULED", publishAt: when }
      );
      /* Someone else changed it meanwhile: look again */
      if (!updated) continue;
      await enqueue(
        FANOUT_JOB,
        { tenantId: ctx.tenantId, announcementId, publishAt: when.toISOString() },
        { delayMs: Math.max(when.getTime() - Date.now(), 0), jobId: `announcement-${announcementId}-${when.getTime()}` }
      );
      return updated;
    }
    throw conflict("This announcement is changing right now. Please try again in a moment.");
  },

  /* Job body: resolve the audience and notify everyone in batches, once. The job claims the
     publication first (fanOutOf = its publishAt): a job for an older publishAt, or a second
     job, finds nothing to claim. A retry of the same job may go on, and skips those already
     notified. */
  fanOut: async ({ tenantId, announcementId, publishAt }) => {
    const ctx = { tenantId, role: "SYSTEM" };
    const when = new Date(publishAt);
    /* Too early (a queue that did not hold the delay, AUD-010): wait for the rest of it. Checked
       before claiming, so the job queued again can still claim the publication. */
    const early = when.getTime() - Date.now();
    if (early > EARLY_TOLERANCE_MS) {
      const current = await announcementRepository.findById(tenantId, announcementId);
      if (!current || current.status !== "SCHEDULED" || new Date(current.publishAt).toISOString() !== publishAt) return;
      logger.warn({ tenantId, announcementId, publishAt }, "Announcement job ran before its time; queued again");
      await enqueue(FANOUT_JOB, { tenantId, announcementId, publishAt }, { delayMs: early });
      return;
    }
    const announcement = await announcementRepository.claimFanOut(tenantId, announcementId, when);
    /* Stale job: unpublished, already sent, rescheduled since, or claimed by another job */
    if (!announcement) return;

    const userIds = await recipients.forAudience(ctx, announcement.audience);
    for (let i = 0; i < userIds.length; i += FANOUT_BATCH) {
      await notificationService.notify(ctx, {
        userIds: userIds.slice(i, i + FANOUT_BATCH),
        type: "ANNOUNCEMENT",
        title: announcement.title,
        body: announcement.body,
        ...messages.staffMessageTemplate("ANNOUNCEMENT", announcement.title),
        data: { announcementId },
        channels: announcement.channels,
        once: { key: "announcementId" }
      });
    }
    await announcementRepository.update(tenantId, announcementId, {
      status: "PUBLISHED",
      publishedAt: new Date(),
      recipientCount: userIds.length
    });
  }
};
