import { ok } from "../../../../common/http/responses.js";
import { financeSettingsService } from "../services/financeSettings.service.js";

const limitNote = limit =>
  Number(limit) > 0
    ? `accountants refund up to ${Number(limit).toFixed(2)} per payment without approval`
    : "every refund needs an administrator's approval";

const backdateNote = days =>
  days > 0
    ? `counter payments can be dated up to ${days} day(s) back`
    : "counter payments are dated today (an administrator can record an older date with a reason)";

export const financeSettingsController = {
  get: async (req, res) =>
    ok(res, await financeSettingsService.get(req.context), "Finance settings retrieved successfully"),

  update: async (req, res) => {
    const settings = await financeSettingsService.update(req.context, req.body);
    const notes = [
      req.body.refundApprovalLimit !== undefined && limitNote(settings.refundApprovalLimit),
      req.body.paymentBackdateDays !== undefined && backdateNote(settings.paymentBackdateDays)
    ].filter(Boolean);
    return ok(res, settings, `Finance settings saved: ${notes.join("; ")}`);
  }
};
