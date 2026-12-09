import { z } from "../../../../common/validation/zod.js";
import { AuditEntry } from "../../../../common/audit/auditLog.responses.js";

/* What /api/v1/administration/audit-logs answers (AUD-174) */
export const auditLogResponses = { one: AuditEntry, many: z.array(AuditEntry) };
