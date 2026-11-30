import { ok } from "../../../../common/http/responses.js";
import { privacySettingsService } from "../services/privacySettings.service.js";

export const privacySettingsController = {
  get: async (req, res) =>
    ok(res, await privacySettingsService.get(req.context), "Privacy settings retrieved successfully"),

  update: async (req, res) =>
    ok(res, await privacySettingsService.update(req.context, req.body), "Privacy settings updated successfully")
};
