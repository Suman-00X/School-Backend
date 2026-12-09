import { z } from "../validation/zod.js";
import { named, wire } from "../openapi/responses.js";

/* An audit trail entry as the activity tabs and the central log send it (AUD-174). Entries are
   MongoDB documents: fields an entry was written without are absent */
const text = () => z.string().nullable().optional();

export const AuditEntry = named(
  "AuditEntry",
  z.object({
    id: wire.objectId(),
    tenantId: z.string(),
    /* "SYSTEM" for jobs, "unknown" for failed sign-ins */
    userId: z.string(),
    role: text(),
    /* Who did it, as they were at the time */
    actor: z.object({ name: text(), role: text() }).nullable().optional(),
    /* "academics.classes.create" */
    permission: text(),
    module: text(),
    action: text(),
    /* The answer's message: "Book issued to Asha Rao" */
    summary: text(),
    entityId: text(),
    /* A recorded read: EXPORT, DOWNLOAD_LINK or SENSITIVE_READ */
    access: text(),
    method: text(),
    path: text(),
    statusCode: z.number().int().nullable().optional(),
    /* The request body, minimised (field names; values only where they say nothing personal) */
    payload: z.unknown().optional(),
    payloadPolicy: text(),
    ipAddress: text(),
    retainUntil: wire.dateTime().nullable().optional(),
    redactedAt: wire.dateTime().nullable().optional(),
    createdAt: wire.dateTime()
  })
);
