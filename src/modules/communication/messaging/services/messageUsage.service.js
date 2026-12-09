import { publish } from "../../../../common/events/events.js";
import { messagingLimitReached } from "../../../../common/messaging/deliveryMetrics.js";
import { getTenant } from "../../../../common/tenancy/tenant.service.js";
import { addMonths, todayIn } from "../../../../common/utils/date.util.js";
import { OUTBOUND_CHANNELS } from "../../shared/constants/communication.constants.js";
import { platformMessagingRepository as repository } from "../repositories/platformMessaging.repository.js";
import { plural } from "../../../../common/utils/format.util.js";

/* Raised once per school, channel and month when the limit stops a message */
export const MESSAGING_LIMIT_REACHED = "communication.messaging.limitReached";

const CHANNEL_NAMES = { SMS: "SMS", WHATSAPP: "WhatsApp", EMAIL: "email" };

/* "YYYY-MM" in the school's time zone */
const monthOf = async tenantId => todayIn((await getTenant(tenantId))?.timezone ?? "UTC").slice(0, 7);

/* Messages per school, channel and month, and the platform owner's monthly limits (AUD-033).
   A message is counted when it is handed to the provider; one the provider refuses is not. */
export const messageUsageService = {
  /* Count one message before it goes out -> { month } to release it if the provider refuses.
     Over the limit: an error with skipDelivery (the delivery is SKIPPED with the reason), and
     the school's administrators are told once that month. exempt: counted, never stopped
     (sign-in codes: a limit must not lock families out). */
  reserve: async (tenantId, channel, { exempt = false } = {}) => {
    const month = await monthOf(tenantId);
    const cap = exempt ? null : await repository.capFor(tenantId, channel);
    const count = await repository.reserve(tenantId, channel, month, cap);
    if (count === null) {
      messagingLimitReached(channel);
      await publish(MESSAGING_LIMIT_REACHED, { tenantId, channel, month, cap });
      throw Object.assign(
        new Error(
          `This school's monthly ${CHANNEL_NAMES[channel]} limit of ${plural(cap, "message")} is reached; nothing more is sent by ${CHANNEL_NAMES[channel]} until next month (ask the platform to raise it)`
        ),
        { skipDelivery: true, code: "MESSAGING_LIMIT" }
      );
    }
    return { month };
  },

  release: (tenantId, channel, { month }) => repository.release(tenantId, channel, month),

  /* The school's usage, the last `months` months (current first), with its limits */
  summary: async (ctx, { months = 6 } = {}) => {
    const current = await monthOf(ctx.tenantId);
    const from = addMonths(`${current}-01`, -(months - 1)).slice(0, 7);
    const rows = await repository.usageSince(ctx.tenantId, from);
    const caps = await repository.capsFor(ctx.tenantId);
    const list = [];
    for (let i = 0; i < months; i++) {
      const month = addMonths(`${current}-01`, -i).slice(0, 7);
      list.push({
        month,
        channels: Object.fromEntries(
          OUTBOUND_CHANNELS.map(channel => [
            channel,
            rows.find(row => row.month === month && row.channel === channel)?.count ?? 0
          ])
        )
      });
    }
    return {
      currentMonth: current,
      limits: Object.fromEntries(OUTBOUND_CHANNELS.map(channel => [channel, caps[channel] ?? null])),
      months: list
    };
  }
};
