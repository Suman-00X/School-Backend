import env from "../../config/env.config.js";
import { withoutPlus } from "../phone.js";
import { callProvider, permanentFailure } from "./http.util.js";

/* MSG91 (India, DLT-compliant), SMS through its v5 Flow API:
     POST {MSG91_BASE_URL}/api/v5/flow/   header authkey: MSG91_AUTH_KEY
     { template_id, sender, short_url: "0", recipients: [{ mobiles: "91XXXXXXXXXX", var1, var2, … }] }
     -> 200 { type: "success", message: "<request id>" } | { type: "error", message }
   The MSG91 template (its id is the template's "provider template id") is created in the
   MSG91 panel with the DLT template id and the exact registered text; its variables are
   named var1, var2, … in the order the catalogue lists them (each is also sent under the
   catalogue's own name). MSG91 answers 200 for some errors: the body's type decides.
   Delivery reports: MSG91 posts them to /api/v1/public/messaging/sms/msg91/reports
   (parseReports below), with the shared secret MSG91_WEBHOOK_TOKEN. */
export const msg91 = {
  name: "msg91",

  send: async ({ to, senderId, dltTemplateId, providerTemplateId, variables }) => {
    const config = env.sms.msg91;
    if (!config.authKey) throw permanentFailure("SMS_DRIVER=msg91 requires MSG91_AUTH_KEY");
    if (!providerTemplateId) {
      throw permanentFailure("This template has no MSG91 template id: add it next to the DLT template id");
    }
    const recipient = { mobiles: withoutPlus(to) };
    variables.forEach(({ name, value }, index) => {
      recipient[`var${index + 1}`] = value;
      recipient[name] = value;
    });
    const { status, ok, body } = await callProvider(`${config.baseUrl.replace(/\/$/, "")}/api/v5/flow/`, {
      headers: { authkey: config.authKey, accept: "application/json" },
      body: {
        [config.templateField]: providerTemplateId,
        sender: senderId,
        short_url: "0",
        /* Carried for the record; MSG91 takes the DLT id from the template */
        DLT_TE_ID: dltTemplateId,
        recipients: [recipient]
      }
    });
    if (ok && body?.type === "success" && body.message) {
      return { provider: "msg91", providerMessageId: String(body.message), status: "QUEUED" };
    }
    const reason = body?.message ?? body?.raw ?? `HTTP ${status}`;
    /* 5xx and timeouts are retried; a refusal is not */
    if (status >= 500) throw new Error(`MSG91 responded ${status}: ${reason}`);
    throw permanentFailure(`MSG91 refused the message: ${reason}`);
  },

  /* A delivery-report body -> [{ providerMessageId, status, error? }]. MSG91 sends JSON, or a
     form with a `data` field holding the JSON: a list of { requestId, report: [{ status, desc }] } */
  parseReports: body => {
    let data = body?.data ?? body;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        return [];
      }
    }
    const items = Array.isArray(data) ? data : [data];
    const out = [];
    for (const item of items) {
      const requestId = item?.requestId ?? item?.request_id ?? item?.requestID;
      if (!requestId) continue;
      const reports = Array.isArray(item.report) ? item.report : [item];
      for (const report of reports) {
        const status = msg91Status(report?.status, report?.desc ?? report?.description);
        if (status)
          out.push({
            providerMessageId: String(requestId),
            status,
            error: status === "FAILED" ? String(report?.desc ?? report?.status ?? "") : null
          });
      }
    }
    return out;
  }
};

/* MSG91 report codes and descriptions: 1 delivered; 2 failed; 8 submitted to the operator;
   9 NDNC, 16/25/26 rejected, 17 blocked (failed). Unknown codes are ignored. */
const msg91Status = (code, desc) => {
  const text = String(desc ?? "");
  if (/deliver/i.test(text) || String(code) === "1") return "DELIVERED";
  if (/fail|reject|block|ndnc|expire|invalid/i.test(text) || ["2", "9", "16", "17", "25", "26"].includes(String(code)))
    return "FAILED";
  if (/submit|sent/i.test(text) || String(code) === "8") return "SENT";
  return null;
};
