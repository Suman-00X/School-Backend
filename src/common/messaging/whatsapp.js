import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";
import { measured } from "./deliveryMetrics.js";
import { outbox } from "./outbox.js";
import { rateLimiter } from "./rateLimit.js";
import { maskPhone } from "./phone.js";
import { metaWhatsApp } from "./providers/metaWhatsApp.js";

/* WhatsApp delivery (AUD-033): approved template messages only.
   Drivers (WHATSAPP_DRIVER): meta (WhatsApp Business Cloud API) | off | console (development:
   logged, SKIPPED) | memory (tests). Production refuses console and memory.

   send({ to (E.164), phoneNumberId, accessToken, templateName, language,
          variables: [{ name, value }], templateKey, text })
   -> { provider, providerMessageId, status: "QUEUED" }; errors as in sms.js */
const skip = message => Object.assign(new Error(message), { skipDelivery: true });

let memoryIds = 0;
/* The real providers wait for their turn under WHATSAPP_RATE_PER_SECOND (AUD-080) */
const turn = rateLimiter(env.messaging.ratePerSecond.whatsapp);

const send = async message => {
  switch (env.whatsapp.driver) {
    case "meta":
      await turn();
      return metaWhatsApp.send(message);
    case "memory": {
      const providerMessageId = `memory-wa-${++memoryIds}`;
      const { accessToken: _token, ...kept } = message;
      outbox.whatsapp.push({ ...kept, providerMessageId });
      return { provider: "memory", providerMessageId, status: "QUEUED" };
    }
    case "off":
      throw skip("WhatsApp is turned off on this server (WHATSAPP_DRIVER=off)");
    default:
      logger.info({ to: maskPhone(message.to), template: message.templateKey }, "WhatsApp (console driver): not sent");
      throw skip("WHATSAPP_DRIVER=console: written to the server log, not sent (development)");
  }
};

/* Counted by channel and outcome: school_messages_total */
export const whatsapp = { send: measured("whatsapp", send) };
