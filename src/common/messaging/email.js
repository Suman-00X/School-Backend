import env from "../config/env.config.js";
import { logger } from "../logging/logger.js";
import { measured } from "./deliveryMetrics.js";
import { outbox } from "./outbox.js";
import { rateLimited } from "./rateLimit.js";

/* Email delivery: SMTP (any provider: SES, SendGrid, Postmark, Gmail…) via
   SMTP_URL, or `console` (logs) / `memory` (tests) */
let transport = null;

const getTransport = async () => {
  if (transport) return transport;
  if (env.email.driver === "smtp") {
    if (!env.email.smtpUrl) throw new Error("EMAIL_DRIVER=smtp requires SMTP_URL");
    const { default: nodemailer } = await import("nodemailer");
    /* Pooled (AUD-080): connections are reused instead of one per message; settings in
       SMTP_URL win over these */
    const smtp = nodemailer.createTransport({
      url: env.email.smtpUrl,
      pool: true,
      maxConnections: env.email.smtpMaxConnections
    });
    transport = rateLimited(env.messaging.ratePerSecond.email, message =>
      smtp.sendMail({ from: env.email.from, ...message })
    );
  } else if (env.email.driver === "memory") {
    transport = async message => {
      if (outbox.emailError) throw outbox.emailError;
      return outbox.email.push({ from: env.email.from, ...message });
    };
  } else {
    /* { logged: true }: nothing was sent (notification deliveries record SKIPPED, not SENT) */
    transport = async message => {
      logger.info({ to: message.to, subject: message.subject }, "Email (console driver)");
      return { logged: true };
    };
  }
  return transport;
};

/* Whether a failed send is the platform's email set-up rather than the address: the
   provider refusing our sender or account (5.7.x policy codes, e.g. "domain is not allowed
   to send"), sign-in failures (EAUTH, 530/534/535), no connection to the server, or no
   SMTP_URL at all. A refused mailbox (5.1.x) or a full one (4.x/5.2.x) is not; those are about
   the address. Reads only codes and the provider's reply, never the connection string. */
const SETUP_CODES = new Set(["EAUTH", "ECONNECTION", "ESOCKET", "ETIMEDOUT", "EDNS", "ECONNREFUSED", "ETLS"]);
export const EMAIL_NOT_SET_UP = "Email is not set up on the platform";
export const emailNotSetUp = error => {
  if (!error) return false;
  if (SETUP_CODES.has(error.code)) return true;
  if ([530, 534, 535].includes(error.responseCode)) return true;
  if (/requires SMTP_URL/.test(error.message ?? "")) return true;
  const reply = [error.response, error.message, ...(error.rejectedErrors ?? []).map(e => e?.response)].join(" ");
  return /\b5\.7\.\d{1,3}\b/.test(reply);
};

export const email = {
  /* { to, subject, text, html?, from?, replyTo? } (from: a school's own sender name on the
     platform's address, see communication/messaging) */
  send: measured("email", async message => (await getTransport())(message))
};
