import { counter } from "../observability/metrics.js";

/* Messages handed to a provider (AR-CQO-3), by channel (sms | whatsapp | email) and outcome:
   sent (the provider took it), skipped (nothing sent on purpose: driver off, console),
   rejected (the provider refused it for good: { permanent }), failed (may be retried).
   Monthly limits reached are counted by the messaging module (messagingLimitReached). */
const messages = counter("messages_total", "Messages handed to a provider, by channel and outcome", [
  "channel",
  "outcome"
]);
const limitReached = counter(
  "messaging_limit_reached_total",
  "Messages refused because the school's monthly limit for the channel is reached",
  ["channel"]
);
/* Present from start-up, so the first failure after a restart is an increase an alert can see */
for (const channel of ["sms", "whatsapp", "email"]) {
  for (const outcome of ["sent", "skipped", "rejected", "failed"]) messages.inc({ channel, outcome }, 0);
  limitReached.inc({ channel }, 0);
}

const outcomeOf = error => {
  if (error?.skipDelivery) return "skipped";
  if (error?.permanent) return "rejected";
  return "failed";
};

/* send(message) -> the same function, counted */
export const measured = (channel, send) => async message => {
  try {
    const result = await send(message);
    /* { logged: true }: the console email driver wrote it to the log instead */
    messages.inc({ channel, outcome: result?.logged ? "skipped" : "sent" });
    return result;
  } catch (error) {
    messages.inc({ channel, outcome: outcomeOf(error) });
    throw error;
  }
};

/* channel: SMS | WHATSAPP | EMAIL (the messaging module's names) */
export const messagingLimitReached = channel => limitReached.inc({ channel: String(channel).toLowerCase() });
