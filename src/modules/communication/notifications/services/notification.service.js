import { notFound } from "../../../../common/http/errors.js";
import { enqueue, enqueueMany } from "../../../../common/jobs/queue.js";
import { accountService } from "../../../users/accounts/index.js";
import { consentService } from "../../../privacy/consents/index.js";
import { DELIVERY_STATUSES } from "../../shared/constants/communication.constants.js";
import { ROUTABLE_TYPES } from "../../shared/constants/messageTemplates.js";
import { dispatchService } from "../../messaging/services/dispatch.service.js";
import { messagingSettingsService } from "../../messaging/services/messagingSettings.service.js";
import { notificationRepository } from "../repositories/notification.repository.js";

export const DELIVER_JOB = "communication.deliver";
/* Large sends (an announcement, a message to many) go as this job: the same work, queued with
   a lower priority so alerts and receipts queued after them still go first (AUD-080) */
export const DELIVER_BULK_JOB = "communication.deliverBulk";
/* Notifications per delivery job: one job sends to up to this many people over one channel */
export const DELIVER_BATCH = 25;

/* Types whose channels the sender picks (a staff message, an announcement): a school's
   fallback order only orders the channels picked */
const PICKED_CHANNELS = ["ANNOUNCEMENT", "MESSAGE"];
const CHANNEL_NAMES = { EMAIL: "email", SMS: "SMS", WHATSAPP: "WhatsApp" };
/* Nothing more to do on this channel (a job run again finds it so) */
const SETTLED = ["QUEUED", "SENT", "DELIVERED", "SKIPPED", "STANDBY", "NOT_NEEDED"];

/* The outbound channels of a notification and whether they are a fallback order (AUD-033):
   the school's route for the type replaces (system alerts) or orders (picked channels) them */
const outboundFor = async (tenantId, type, channels) => {
  const requested = channels.filter(channel => channel !== "IN_APP");
  const route = ROUTABLE_TYPES.includes(type)
    ? (await messagingSettingsService.profile(tenantId)).routes?.[type]
    : null;
  if (!route?.length) return { outbound: requested, fallback: false };
  if (!PICKED_CHANNELS.includes(type)) return { outbound: [...new Set(route)], fallback: route.length > 1 };
  if (!requested.length) return { outbound: [], fallback: false };
  const ordered = [...route.filter(c => requested.includes(c)), ...requested.filter(c => !route.includes(c))];
  return { outbound: [...new Set(ordered)], fallback: ordered.length > 1 };
};

/* A fallback order moves on: the next channel waiting is tried */
const tryNext = async (tenantId, notification, after) => {
  if (!notification.fallback) return;
  const order = notification.deliveries.filter(d => d.channel !== "IN_APP").map(d => d.channel);
  const next = order.slice(order.indexOf(after) + 1).find(channel => {
    const status = notification.deliveries.find(d => d.channel === channel)?.status;
    return status === "STANDBY" || status === "NOT_NEEDED";
  });
  if (!next) return;
  await notificationRepository.setDelivery(notification.id, next, { status: "PENDING", error: null });
  await enqueue(DELIVER_JOB, { tenantId, notificationId: notification.id, channel: next });
};

/* An earlier channel got through: the later ones are not needed (a failure reported later
   wakes the next one up again) */
const noLongerNeeded = async (notification, after) => {
  if (!notification.fallback) return;
  const order = notification.deliveries.filter(d => d.channel !== "IN_APP").map(d => d.channel);
  for (const channel of order.slice(order.indexOf(after) + 1)) {
    if (notification.deliveries.find(d => d.channel === channel)?.status === "STANDBY") {
      await notificationRepository.setDelivery(notification.id, channel, { status: "NOT_NEEDED" });
    }
  }
};

/* Why this channel may not carry the message to this person, or null */
const refusal = async (tenantId, notification, account, channel) => {
  const ctx = { tenantId };
  const studentId = notification.data?.studentId;
  if (!(await consentService.messageAllowed(ctx, studentId, channel))) {
    return `The parents withdrew or refused consent to messages by ${CHANNEL_NAMES[channel]}`;
  }
  if (
    channel === "WHATSAPP" &&
    !(await consentService.whatsappOptedIn(ctx, { studentId, userId: notification.userId }))
  ) {
    return "No WhatsApp opt-in recorded (consent: Messages by WhatsApp)";
  }
  if (channel === "EMAIL") return account?.email ? null : "No email on file";
  if (!account?.phoneE164) {
    return account?.phone ? "The phone on file is not an Indian mobile number" : "No mobile number on file";
  }
  if (!notification.template?.key) return `There is no ${CHANNEL_NAMES[channel]} template for this kind of message`;
  return null;
};

export const notificationService = {
  /* Send one message to many people. IN_APP is always stored; EMAIL, SMS and WHATSAPP are
     queued (all at once, or one after another when the school set a fallback order for the
     type). template: { key, variables } what SMS and WhatsApp send (a registered template).
     -> number of notifications created */
  /* once: { key } -> users who already have this type of notification with the same data[key]
     are skipped (a retried fan-out sends nobody twice) */
  notify: async (
    ctx,
    { userIds, type, title, body, sms: smsText, template, data = {}, channels = ["IN_APP"], once }
  ) => {
    let recipients = [...new Set(userIds)].filter(Boolean);
    if (once && recipients.length) {
      const done = await notificationRepository.alreadyNotified(ctx.tenantId, {
        type,
        key: once.key,
        value: data[once.key],
        userIds: recipients
      });
      recipients = recipients.filter(userId => !done.has(userId));
    }
    if (!recipients.length) return 0;

    const { outbound, fallback } = await outboundFor(ctx.tenantId, type, channels);
    const deliveries = [
      { channel: "IN_APP", status: "SENT", sentAt: new Date() },
      ...outbound.map((channel, index) => ({ channel, status: fallback && index > 0 ? "STANDBY" : "PENDING" }))
    ];
    const ids = await notificationRepository.insertMany(
      ctx.tenantId,
      recipients.map(userId => ({
        userId,
        type,
        title,
        body,
        sms: smsText,
        ...(template && { template }),
        ...(fallback && { fallback }),
        data,
        deliveries,
        ...(once && { onceKey: `${type}:${data[once.key]}:${userId}` })
      }))
    );

    /* One job per channel and batch of people (AUD-080), not one per person */
    const first = fallback ? outbound.slice(0, 1) : outbound;
    const name = type === "ANNOUNCEMENT" || ids.length > DELIVER_BATCH ? DELIVER_BULK_JOB : DELIVER_JOB;
    const jobs = [];
    for (let i = 0; i < ids.length; i += DELIVER_BATCH) {
      const notificationIds = ids.slice(i, i + DELIVER_BATCH);
      for (const channel of first) jobs.push({ name, data: { tenantId: ctx.tenantId, notificationIds, channel } });
    }
    await enqueueMany(jobs);
    return ids.length;
  },

  /* For a staff message or announcement: why a picked channel cannot be used now (template not
     registered, no sender), or null -> the request is refused with it (422) */
  channelProblem: async (ctx, { type, channels }) => {
    for (const channel of channels.filter(c => c === "SMS" || c === "WHATSAPP")) {
      const reason = await dispatchService.unavailable(ctx.tenantId, channel, type);
      if (reason) return reason;
    }
    return null;
  },

  /* Job body: deliver a batch of notifications over one channel ({ notificationIds }, or one
     { notificationId } as queued before AUD-080). Each is tried even when an earlier one failed;
     the job then fails with the first retryable error, and its retry skips those already sent. */
  deliverBatch: async ({ tenantId, notificationIds, notificationId, channel }, info = {}) => {
    let retry = null;
    for (const id of notificationIds ?? [notificationId]) {
      try {
        await notificationService.deliver({ tenantId, notificationId: id, channel }, info);
      } catch (error) {
        retry ??= error;
      }
    }
    if (retry) throw retry;
  },

  /* Deliver one notification over one channel. { attempt, attempts }: the job's try */
  deliver: async ({ tenantId, notificationId, channel }, info = {}) => {
    const notification = await notificationRepository.findById(tenantId, notificationId);
    if (!notification) return;
    const delivery = notification.deliveries.find(d => d.channel === channel);
    if (!delivery || SETTLED.includes(delivery.status)) return;

    const [account] = await accountService.findManyByIds({ tenantId }, [notification.userId]);
    const reason = await refusal(tenantId, notification, account, channel);
    if (reason) {
      await notificationRepository.setDelivery(notificationId, channel, { status: "SKIPPED", error: reason });
      await tryNext(tenantId, notification, channel);
      return;
    }

    const ctx = { tenantId };
    try {
      const result =
        channel === "EMAIL"
          ? await dispatchService.sendEmail(ctx, {
              to: account.email,
              subject: notification.title,
              text: notification.body
            })
          : await dispatchService.send(ctx, {
              channel,
              to: account.phoneE164,
              templateKey: notification.template.key,
              variables: notification.template.variables,
              ref: { type: "NOTIFICATION", id: notificationId }
            });
      await notificationRepository.setDelivery(notificationId, channel, {
        status: result.status,
        sentAt: new Date(),
        statusAt: new Date(),
        provider: result.provider,
        providerMessageId: result.providerMessageId ?? null,
        error: null
      });
      await noLongerNeeded(notification, channel);
    } catch (error) {
      /* Not sent on purpose (channel off, template not registered, monthly limit): nothing to retry */
      if (error.skipDelivery) {
        await notificationRepository.setDelivery(notificationId, channel, { status: "SKIPPED", error: error.message });
        await tryNext(tenantId, notification, channel);
        return;
      }
      await notificationRepository.setDelivery(notificationId, channel, { status: "FAILED", error: error.message });
      const lastTry = error.permanent || !info.attempts || info.attempt >= info.attempts;
      if (lastTry) await tryNext(tenantId, notification, channel);
      if (!error.permanent) throw error;
    }
  },

  /* A provider's delivery report for one of this school's notifications (webhooks) */
  applyProviderStatus: async ({ tenantId, notificationId, channel, status, error }) => {
    const notification = await notificationRepository.findById(tenantId, notificationId);
    if (!notification) return;
    await notificationRepository.setDelivery(notificationId, channel, {
      status,
      statusAt: new Date(),
      error: status === "FAILED" ? (error ?? "The provider reported it undelivered") : null
    });
    if (status === "FAILED") await tryNext(tenantId, notification, channel);
  },

  /* Inbox of the signed-in person */
  inbox: (ctx, { page, limit, unread, type }) =>
    notificationRepository.list(ctx.tenantId, {
      page,
      limit,
      filter: { userId: ctx.userId, ...(unread && { readAt: null }), ...(type && { type }) },
      projection: { deliveries: 0, sms: 0, template: 0 }
    }),

  unreadCount: async ctx => ({
    unread: await notificationRepository.count(ctx.tenantId, { userId: ctx.userId, readAt: null })
  }),

  markRead: async (ctx, notificationId, read) => {
    const notification = await notificationRepository.findOne(ctx.tenantId, {
      _id: notificationId,
      userId: ctx.userId
    });
    if (!notification) throw notFound("Notification");
    /* As in the inbox: not the delivery details (provider errors and ids), the SMS text or template */
    const {
      deliveries: _deliveries,
      sms: _sms,
      template: _template,
      ...inboxView
    } = await notificationRepository.update(ctx.tenantId, notificationId, { readAt: read ? new Date() : null });
    return inboxView;
  },

  markAllRead: async ctx => {
    const result = await notificationRepository.updateMany(
      ctx.tenantId,
      { userId: ctx.userId, readAt: null },
      { readAt: new Date() }
    );
    return { updated: result.modifiedCount };
  },

  /* Delivery report of everything sent for one source (e.g. an announcement) */
  deliveryReport: async (ctx, filter) => {
    const { rows } = await notificationRepository.list(ctx.tenantId, {
      filter,
      limit: 100_000,
      projection: { deliveries: 1 }
    });
    const report = {};
    for (const { deliveries } of rows) {
      for (const { channel, status } of deliveries) {
        report[channel] ??= Object.fromEntries(DELIVERY_STATUSES.map(state => [state, 0]));
        report[channel][status]++;
      }
    }
    return { recipients: rows.length, channels: report };
  }
};
