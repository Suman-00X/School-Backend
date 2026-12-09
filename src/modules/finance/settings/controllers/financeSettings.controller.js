import { ok } from "../../../../common/http/responses.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { financeSettingsService } from "../services/financeSettings.service.js";
import { plural } from "../../../../common/utils/format.util.js";

/* money: the school's (D-90) */
const limitNote = (limit, money) =>
  Number(limit) > 0
    ? `accountants refund up to ${money(limit)} per payment without approval`
    : "every refund needs an administrator's approval";

const backdateNote = days =>
  days > 0
    ? `counter payments can be dated up to ${plural(days, "day")} back`
    : "counter payments are dated today (an administrator can record an older date with a reason)";

export const financeSettingsController = {
  get: async (req, res) =>
    ok(res, await financeSettingsService.get(req.context), "Finance settings retrieved successfully"),

  update: async (req, res) => {
    const settings = await financeSettingsService.update(req.context, req.body);
    const notes = [
      req.body.refundApprovalLimit !== undefined &&
        limitNote(settings.refundApprovalLimit, (await schoolFormat(req.context.tenantId)).money),
      req.body.paymentBackdateDays !== undefined && backdateNote(settings.paymentBackdateDays)
    ].filter(Boolean);
    return ok(res, settings, `Finance settings saved: ${notes.join("; ")}`);
  }
};
