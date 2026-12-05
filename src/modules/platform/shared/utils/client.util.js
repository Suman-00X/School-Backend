/* Where a console request came from, for the audit trail */
export const clientOf = req => ({ ipAddress: req.ip, userAgent: req.get("user-agent") });
