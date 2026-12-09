import { subscribe } from "../../../common/events/events.js";
import { schoolFormat } from "../../../common/tenancy/tenant.service.js";
import { claimOnce } from "../../../common/jobs/claims.js";
import { MESSAGING_LIMIT_REACHED } from "../messaging/index.js";
import { notificationService } from "../notifications/index.js";
import { recipients } from "../shared/services/recipients.service.js";
import { messages } from "../shared/templates/messages.js";

/* The school reached its monthly limit on a channel (AUD-033): its administrators hear once
   that month, in-app (the channel itself is what ran out) */
subscribe(MESSAGING_LIMIT_REACHED, "communication.messagingLimit", async ({ tenantId, channel, month, cap }) => {
  if (!(await claimOnce(`messaging-limit:${tenantId}:${channel}:${month}`))) return;
  const ctx = { tenantId, role: "SYSTEM" };
  await notificationService.notify(ctx, {
    userIds: await recipients.forAudience(ctx, { roles: ["ADMIN"] }),
    type: "MESSAGING_LIMIT",
    ...messages.messagingLimitReached({ channel, month, cap, format: await schoolFormat(tenantId) }),
    data: { channel, month }
  });
});
