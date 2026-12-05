import { createRepository } from "../../../../common/database/repository.js";
import { messageTemplates, messagingSettings } from "../models/messaging.schema.js";

/* The school's own sender settings and template registrations (school database) */
export const messagingSettingsRepository = createRepository({
  table: messagingSettings,
  queryKey: "messagingSettings",
  hiddenColumns: ["whatsappAccessToken"]
});

export const messageTemplateRepository = createRepository({ table: messageTemplates, queryKey: "messageTemplates" });
