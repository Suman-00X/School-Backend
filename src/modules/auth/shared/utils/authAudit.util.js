import AuditLog from "../../../../common/audit/auditLog.model.js";
import { logger } from "../../../../common/logging/logger.js";

/* The account as the audit trail names it: { name, role } */
export const actorSnapshot = user => ({ name: `${user.firstName} ${user.lastName}`.trim(), role: user.role });

/* Sign-in events go to the audit trail too (the audit middleware only sees signed-in writes).
   A failure to record never breaks sign-in. */
export const auditAuth = ({ tenantId, userId, role, actor, event, statusCode, ipAddress }) =>
  AuditLog.create({
    tenantId,
    userId: userId ?? "unknown",
    role,
    /* Who signed in, as { name, role } at the time, like the entries the audit middleware writes */
    ...(actor && { actor }),
    permission: `auth.${event}`,
    method: "POST",
    path: `/api/v1/auth/${event}`,
    statusCode,
    ipAddress
  }).catch(error => logger.warn({ err: error }, "Could not record auth event"));
