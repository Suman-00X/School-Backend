import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays } from "../../../../common/utils/date.util.js";
import { withUserName } from "../../shared/utils/userNames.util.js";
import { financeSettingsRepository as settings } from "../repositories/financeSettings.repository.js";

export const FINANCE_SETTING_DEFAULTS = { refundApprovalLimit: 0, paymentBackdateDays: 7, prorataRule: "FULL_MONTH" };
const DEFAULTS = FINANCE_SETTING_DEFAULTS;

/* today and earliestPaymentDate: the dates a counter payment may carry now, at the school */
const view = async (ctx, row) => {
  const paymentBackdateDays = row?.paymentBackdateDays ?? DEFAULTS.paymentBackdateDays;
  const today = await tenantToday(ctx.tenantId);
  return {
    refundApprovalLimit: row?.refundApprovalLimit ?? DEFAULTS.refundApprovalLimit,
    paymentBackdateDays,
    prorataRule: row?.prorataRule ?? DEFAULTS.prorataRule,
    today,
    earliestPaymentDate: addDays(today, -paymentBackdateDays),
    updatedBy: row?.updatedBy ?? null,
    updatedAt: row?.updatedAt ?? null
  };
};

export const financeSettingsService = {
  get: async ctx => withUserName(ctx, await view(ctx, await settings.findOne(ctx.tenantId, [])), ["updatedBy"]),

  /* Administrator: change the settings (the row is created on first change) */
  update: async (ctx, changes) => {
    const existing = await settings.findOne(ctx.tenantId, []);
    const values = { ...changes, updatedBy: ctx.userId };
    if (existing) await settings.update(ctx.tenantId, existing.id, values);
    else await settings.create(ctx.tenantId, values);
    return financeSettingsService.get(ctx);
  },

  /* For refunds: up to how much an accountant refunds without approval (0: never) */
  refundApprovalLimit: async (ctx, { dbc } = {}) =>
    (await settings.findOne(ctx.tenantId, [], { dbc }))?.refundApprovalLimit ?? DEFAULTS.refundApprovalLimit,

  /* For transport and hostel billing: how a month used in part is charged */
  prorataRule: async (ctx, { dbc } = {}) =>
    (await settings.findOne(ctx.tenantId, [], { dbc }))?.prorataRule ?? DEFAULTS.prorataRule,

  /* For counter payments: how many days back a payment may be dated without an administrator */
  paymentBackdateDays: async (ctx, { dbc } = {}) =>
    (await settings.findOne(ctx.tenantId, [], { dbc }))?.paymentBackdateDays ?? DEFAULTS.paymentBackdateDays
};
