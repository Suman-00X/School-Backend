import express from "express";
import { createRouter } from "../../../../common/http/router.js";
import { documented } from "../../../../common/openapi/openapi.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { messagingController as controller } from "../controllers/messaging.controller.js";
import { MESSAGING_PERMISSIONS as can } from "../permissions/messaging.permissions.js";
import { messagingValidators as rules } from "../validators/messaging.validator.js";

/* /api/v1/communication/messaging: sender settings, template registrations, usage */
export const messagingRoutes = createRouter();
messagingRoutes.get("/settings", authorize(can.read), controller.settings);
messagingRoutes.patch("/settings", authorize(can.manage), validate(rules.updateSettings), controller.updateSettings);
messagingRoutes.get("/templates", authorize(can.read), controller.templates);
messagingRoutes.put(
  "/templates/:channel/:templateKey",
  authorize(can.manage),
  validate(rules.saveTemplate),
  controller.saveTemplate
);
messagingRoutes.delete(
  "/templates/:channel/:templateKey",
  authorize(can.manage),
  validate(rules.template),
  controller.removeTemplate
);
messagingRoutes.get("/usage", authorize(can.read), validate(rules.usage), controller.usage);

/* /api/v1/public/messaging: delivery reports from the providers (no token: each provider's
   own proof, see services/providerReports.service.js) */
export const messagingWebhookRoutes = createRouter();
messagingWebhookRoutes.post(
  "/sms/msg91/reports",
  documented({
    summary: "MSG91 delivery reports",
    description: "Verified by the shared token MSG91_WEBHOOK_TOKEN (X-Webhook-Token header or ?token=). JSON or form.",
    responses: { 200: { description: "Applied" }, 401: { description: "Unverified" } }
  }),
  express.urlencoded({ extended: false, limit: "1mb" }),
  controller.msg91Reports
);
messagingWebhookRoutes.post(
  "/sms/http/reports",
  documented({
    summary: "Delivery reports of the generic HTTP SMS driver",
    description:
      "X-Signature: sha256=HMAC-SHA256(SMS_WEBHOOK_SECRET, raw body). Body { id, status, error? } or a list.",
    responses: { 200: { description: "Applied" }, 401: { description: "Unverified" } }
  }),
  controller.httpReports
);
messagingWebhookRoutes.get(
  "/whatsapp/meta",
  documented({
    summary: "WhatsApp webhook verification (Meta)",
    description: "Echoes hub.challenge when hub.verify_token is WHATSAPP_WEBHOOK_VERIFY_TOKEN.",
    responses: { 200: { description: "The challenge" }, 403: { description: "Refused" } }
  }),
  controller.metaVerify
);
messagingWebhookRoutes.post(
  "/whatsapp/meta",
  documented({
    summary: "WhatsApp message status updates (Meta)",
    description: "X-Hub-Signature-256: sha256=HMAC-SHA256(WHATSAPP_APP_SECRET, raw body).",
    responses: { 200: { description: "Applied" }, 401: { description: "Unverified" } }
  }),
  controller.metaReports
);
