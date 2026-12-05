import env from "../../config/env.config.js";

/* One HTTP call to a messaging provider: bounded by MESSAGING_HTTP_TIMEOUT_MS, the body read
   as JSON when it is JSON. -> { status, ok, body } (never throws for an HTTP error status) */
export const callProvider = async (url, { method = "POST", headers = {}, body }) => {
  const response = await fetch(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(env.messaging.httpTimeoutMs)
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text.slice(0, 500) };
  }
  return { status: response.status, ok: response.ok, body: parsed };
};

/* A provider refused the message for a reason a retry cannot fix (bad template, number,
   credentials): the delivery is FAILED at once and the next channel is tried */
export const permanentFailure = message => Object.assign(new Error(message), { permanent: true });

/* Provider statuses -> ours: QUEUED (accepted, waiting), SENT (handed to the operator),
   DELIVERED (reached the handset or was read), FAILED */
export const PROVIDER_STATUSES = ["QUEUED", "SENT", "DELIVERED", "FAILED"];
