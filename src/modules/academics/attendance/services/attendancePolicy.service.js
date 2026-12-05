/* The attendance policy: edit window, override roles and the attendance mode in force or scheduled */
import { transaction } from "../../../../common/database/postgres.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { attendancePolicyRepository } from "../repositories/attendance.repository.js";
import { attendanceModeService } from "./attendanceMode.service.js";

export const attendancePolicyService = {
  /* The edit window and override roles, plus the mode in force and what is scheduled */
  get: async ctx => {
    const policy = await attendancePolicyRepository.ensure(ctx.tenantId);
    return { ...policy, ...(await attendanceModeService.view(ctx, await tenantToday(ctx.tenantId))) };
  },

  update: async (ctx, { mode, modeEffectiveFrom, ...settings }) => {
    const policy = await attendancePolicyRepository.ensure(ctx.tenantId);
    const change = await transaction(async tx => {
      await attendancePolicyRepository.lock(ctx.tenantId, policy.id, { dbc: tx });
      /* Read under the lock: a register for today taken meanwhile is already committed */
      const today = await tenantToday(ctx.tenantId);
      if (Object.keys(settings).length) {
        await attendancePolicyRepository.update(ctx.tenantId, policy.id, settings, { dbc: tx });
      }
      return mode
        ? attendanceModeService.schedule(ctx, { mode, effectiveFrom: modeEffectiveFrom }, { dbc: tx, today })
        : null;
    });
    return { ...(await attendancePolicyService.get(ctx)), change };
  }
};
