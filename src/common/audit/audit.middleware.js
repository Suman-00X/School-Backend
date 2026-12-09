import { logger } from "../logging/logger.js";
import { counter } from "../observability/metrics.js";
import { runInTenant } from "../tenancy/context.js";
import AuditLog from "./auditLog.model.js";
import { PAYLOAD_POLICY, minimiseAuditPayload } from "./redact.js";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/* The id the request acted on: the created/returned record, else the last :param */
const entityIdOf = res => res.locals.entityId ?? Object.values(res.locals.params ?? {}).at(-1);

/* Entries that could not be written (AUD-064): logged and counted, never thrown at the
   request that caused them. source: request (this middleware) | system (recordAudit) */
const auditFailures = counter("audit_write_failures_total", "Audit-trail entries that could not be written", [
  "source"
]);
for (const source of ["request", "system"]) auditFailures.inc({ source }, 0);

const writeFailed = (error, source, entry) => {
  auditFailures.inc({ source });
  logger.error(
    {
      err: error,
      tenantId: entry.tenantId,
      userId: entry.userId,
      permission: entry.permission,
      method: entry.method,
      path: entry.path
    },
    "Audit entry not written"
  );
};

/* An entry for a change no signed-in request made (a gateway webhook, a job), in the school's
   own database: { tenantId, userId ("SYSTEM"), role, permission, summary, entityId, ... }.
   A failure is logged and counted, never thrown. */
export const recordAudit = ({ payload, ...entry }) =>
  runInTenant(entry.tenantId, () =>
    AuditLog.create({
      ...entry,
      ...(payload && { payload: minimiseAuditPayload(payload) }),
      payloadPolicy: PAYLOAD_POLICY
    })
  ).catch(error => writeFailed(error, "system", entry));

/* Who acted, as { name, role } at the time. The accounts live in a module, so the application
   registers the lookup at start-up (src/routes.js) and the framework never imports module code. */
let actorResolver = null;

export const registerAuditActor = fn => {
  actorResolver = fn;
};

/* A failed lookup only leaves the snapshot out. Also used for entries written outside a
   request (sign-in events) and, when reading, for older entries recorded without one. */
export const actorOf = async ctx => {
  if (!actorResolver) return undefined;
  return (await Promise.resolve(actorResolver(ctx)).catch(() => null)) ?? undefined;
};

/* Reads worth recording (AR-C2A-5): a handler sets res.locals.auditRead =
   { access: "EXPORT" | "DOWNLOAD_LINK" | "SENSITIVE_READ", entityId?, summary?, count?, details? }.
   The entry says who read what (ids, counts, filters), never the data itself. */
const readPayload = ({ count, details }, query) => ({
  ...(query && Object.keys(query).length && { query: minimiseAuditPayload(query) }),
  ...(count !== undefined && { count }),
  ...details
});

/* Mounted once for the whole API: records every successful write, and the reads a handler
   marks (res.locals.auditRead), after the response is sent. A logging failure never affects
   the request; it is logged and counted (school_audit_write_failures_total). */
export const auditTrail = (req, res, next) => {
  const write = WRITE_METHODS.has(req.method);

  res.on("finish", () => {
    const read = write ? undefined : res.locals.auditRead;
    if (!write && !read) return;
    /* skipAudit: a POST that changed nothing (an agent tool that only reads) */
    if (!req.context || res.statusCode >= 400 || (write && res.locals.skipAudit)) return;

    /* In the school's own database (the request's context may be gone by now) */
    runInTenant(req.context.tenantId, async () =>
      AuditLog.create({
        tenantId: req.context.tenantId,
        userId: req.context.userId,
        role: req.context.role,
        actor: await actorOf(req.context),
        /* module and action follow from the permission (see the model), unless the
           handler filed the change under the module it concerns (res.locals.auditModule) */
        module: res.locals.auditModule,
        permission: res.locals.permission,
        summary: read?.summary ?? res.locals.summary,
        entityId: read?.entityId ?? entityIdOf(res),
        ...(read && { access: read.access }),
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        /* Field names and non-personal values only (redact.js): never a copy of the record */
        payload: read ? readPayload(read, req.query) : minimiseAuditPayload(req.body),
        payloadPolicy: PAYLOAD_POLICY,
        ipAddress: req.ip
      })
    ).catch(error =>
      writeFailed(error, "request", {
        tenantId: req.context.tenantId,
        userId: req.context.userId,
        permission: res.locals.permission,
        method: req.method,
        /* The route template, never ids or query values */
        path: req.routePattern
      })
    );
  });

  next();
};
