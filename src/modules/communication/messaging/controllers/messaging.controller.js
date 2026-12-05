import { done, ok } from "../../../../common/http/responses.js";
import { messageTemplatesService } from "../services/messageTemplates.service.js";
import { messageUsageService } from "../services/messageUsage.service.js";
import { messagingSettingsService } from "../services/messagingSettings.service.js";
import { providerReportsService } from "../services/providerReports.service.js";

export const messagingController = {
  settings: async (req, res) => ok(res, await messagingSettingsService.get(req.context), "Messaging settings"),

  updateSettings: async (req, res) =>
    ok(res, await messagingSettingsService.update(req.context, req.body), "Messaging settings saved"),

  templates: async (req, res) => ok(res, await messageTemplatesService.list(req.context), "Message templates"),

  saveTemplate: async (req, res) => {
    const { channel, templateKey } = req.params;
    const { note: _note, ...data } = req.body;
    const saved = await messageTemplatesService.save(req.context, channel, templateKey, data);
    return ok(
      res,
      saved,
      saved.registered
        ? `${saved.label} (${channel}) is registered`
        : `${saved.label} (${channel}) saved; it is not usable until it has its ${channel === "SMS" ? "DLT template id" : "WhatsApp template name"}`
    );
  },

  removeTemplate: async (req, res) => {
    await messageTemplatesService.remove(req.context, req.params.channel, req.params.templateKey);
    return done(res, "The school's registration of this template was removed");
  },

  usage: async (req, res) =>
    ok(res, await messageUsageService.summary(req.context, req.query), "Messages sent per month"),

  /* Public webhooks: verified, then 200 so the provider stops retrying */
  msg91Reports: async (req, res) => {
    const token = req.get("x-webhook-token") ?? req.query.token;
    if (!providerReportsService.verify.msg91({ token })) {
      return res.status(401).json({ success: false, message: "Unverified delivery report" });
    }
    return ok(res, await providerReportsService.apply("msg91", req.body), "Delivery report received");
  },

  httpReports: async (req, res) => {
    if (!providerReportsService.verify.http({ rawBody: req.rawBody, signature: req.get("x-signature") })) {
      return res.status(401).json({ success: false, message: "Unverified delivery report" });
    }
    return ok(res, await providerReportsService.apply("http", req.body), "Delivery report received");
  },

  metaVerify: (req, res) => {
    const challenge = providerReportsService.metaChallenge({
      mode: req.query["hub.mode"],
      token: req.query["hub.verify_token"],
      challenge: req.query["hub.challenge"]
    });
    if (challenge === null) return res.status(403).json({ success: false, message: "Verification refused" });
    return res.type("text/plain").send(challenge);
  },

  metaReports: async (req, res) => {
    if (!providerReportsService.verify.meta({ rawBody: req.rawBody, signature: req.get("x-hub-signature-256") })) {
      return res.status(401).json({ success: false, message: "Unverified webhook" });
    }
    return ok(res, await providerReportsService.apply("meta", req.body), "Status update received");
  }
};
