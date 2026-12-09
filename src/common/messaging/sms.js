import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";
import { measured } from "./deliveryMetrics.js";
import { outbox } from "./outbox.js";
import { rateLimiter } from "./rateLimit.js";
import { maskPhone } from "./phone.js";
import { httpSms } from "./providers/httpSms.js";
import { msg91 } from "./providers/msg91.js";

/* SMS delivery (AUD-033). Every message is a registered DLT template: the caller (the
   communication module's dispatcher) has already resolved the sender id (header), principal
   entity id, DLT template id and the exact text with its variables.

   Drivers (SMS_DRIVER, read on every send):
   - msg91: MSG91's v5 Flow API (providers/msg91.js)
   - http: JSON to SMS_HTTP_URL, for a gateway behind your own adapter (providers/httpSms.js)
   - off: SMS not used; deliveries are SKIPPED
   - console: development; writes a line (the number masked) and the delivery is SKIPPED,
     never SENT: nothing left the server
   - memory: tests; kept in outbox.sms, answered like a provider that accepted it
   Production refuses console and memory (env.config.js).

   send({ to (E.164), text, senderId, entityId, dltTemplateId, providerTemplateId,
          variables: [{ name, value }], templateKey })
   -> { provider, providerMessageId, status: "QUEUED" }. Throws { skipDelivery } when nothing
   was sent on purpose, { permanent } when the provider refused, else a retryable error. */
const skip = message => Object.assign(new Error(message), { skipDelivery: true });

let memoryIds = 0;
/* The real providers wait for their turn under SMS_RATE_PER_SECOND (AUD-080) */
const turn = rateLimiter(env.messaging.ratePerSecond.sms);

const send = async message => {
  switch (env.sms.driver) {
    case "msg91":
      await turn();
      return msg91.send(message);
    case "http":
      await turn();
      return httpSms.send(message);
    case "memory": {
      const providerMessageId = `memory-sms-${++memoryIds}`;
      outbox.sms.push({ ...message, providerMessageId });
      return { provider: "memory", providerMessageId, status: "QUEUED" };
    }
    case "off":
      throw skip("SMS is turned off on this server (SMS_DRIVER=off)");
    default:
      logger.info(
        { to: maskPhone(message.to), template: message.templateKey, length: message.text?.length },
        "SMS (console driver): not sent"
      );
      throw skip("SMS_DRIVER=console: written to the server log, not sent (development)");
  }
};

/* The provider whose delivery reports a webhook carries */
export const smsProviders = { msg91, http: httpSms };

/* Counted by channel and outcome: school_messages_total */
export const sms = { send: measured("sms", send) };
