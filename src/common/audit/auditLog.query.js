import { createMongoRepository } from "../database/mongoRepository.js";
import { notFound } from "../http/errors.js";
import { z } from "../validation/zod.js";
import { date, id } from "../validation/schemas.js";
import { actorOf } from "./audit.middleware.js";
import AuditLog from "./auditLog.model.js";

/* Reading the audit trail: the central log (administration/audit-logs) and every module's
   activity tab (activity.routes.js) share these filters. Entries are never changed. */

const repository = createMongoRepository(AuditLog);

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* Query filters (zod), for listQuery() */
export const auditLogFilters = {
  userId: id().optional(),
  /* Exact key ("users.students.admit") or a prefix ending in a dot ("finance.") */
  permission: z
    .string()
    .regex(/^[a-zA-Z.]{2,100}$/, "must be a permission key or a prefix like finance.")
    .optional(),
  entityId: z.string().max(64).optional(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
  /* Recorded reads only (exports, download links, sensitive reads): any, or one kind */
  access: z.enum(["ANY", "EXPORT", "DOWNLOAD_LINK", "SENSITIVE_READ"]).optional(),
  /* Inclusive days (UTC) */
  from: date().optional(),
  to: date().optional(),
  /* Words in the entry's summary, any casing: "Asha Rao" */
  search: z.string().trim().min(1).max(100).optional()
};

/* Any module, by key: "hostel", "finance" */
export const auditModuleFilter = () =>
  z
    .string()
    .regex(/^[a-z][a-zA-Z]{1,40}$/, "must be a module such as hostel or finance")
    .optional();

export const auditLogEntryParams = z.object({
  auditLogId: z.string().regex(/^[0-9a-f]{24}$/, "must be a valid id")
});

const filterOf = ({ module, userId, permission, entityId, method, access, from, to, search }) => ({
  ...(module && { module }),
  ...(userId && { userId }),
  ...(permission && {
    permission: permission.endsWith(".") ? { $regex: `^${escapeRegex(permission)}` } : permission
  }),
  ...(entityId && { entityId }),
  ...(method && { method }),
  ...(access && { access: access === "ANY" ? { $exists: true } : access }),
  ...((from || to) && {
    createdAt: {
      ...(from && { $gte: new Date(`${from}T00:00:00Z`) }),
      ...(to && { $lte: new Date(`${to}T23:59:59.999Z`) })
    }
  }),
  ...(search && { summary: { $regex: escapeRegex(search), $options: "i" } })
});

/* Entries recorded without an actor snapshot (sign-ins before it was kept) name the account as
   it is now, looked up once per person on the page; "unknown" and departed accounts stay unnamed */
const withActors = async (tenantId, rows) => {
  const missing = [
    ...new Set(rows.filter(r => !r.actor?.name && r.userId && r.userId !== "unknown").map(r => r.userId))
  ];
  if (!missing.length) return rows;
  const found = new Map(await Promise.all(missing.map(async userId => [userId, await actorOf({ tenantId, userId })])));
  return rows.map(r => (!r.actor?.name && found.get(r.userId) ? { ...r, actor: found.get(r.userId) } : r));
};

export const auditLogs = {
  /* Newest first -> { rows, meta } */
  list: async (tenantId, { page, limit, ...filters }) => {
    const result = await repository.list(tenantId, { page, limit, filter: filterOf(filters) });
    return { ...result, rows: await withActors(tenantId, result.rows) };
  },

  /* One entry; `module` limits it to that module's log */
  getById: async (tenantId, auditLogId, { module } = {}) => {
    const entry = await repository.findById(tenantId, auditLogId);
    if (!entry || (module && entry.module !== module)) throw notFound("Audit log entry");
    const [named] = await withActors(tenantId, [entry]);
    return named;
  }
};
