import { createRepository } from "../../../../common/database/repository.js";
import { privacySettings } from "../models/privacySettings.schema.js";

export const privacySettingsRepository = createRepository({ table: privacySettings, queryKey: "privacySettings" });
