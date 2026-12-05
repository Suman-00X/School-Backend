import AuditLog from "../../../../common/audit/auditLog.model.js";
import { logger } from "../../../../common/logging/logger.js";
import { runInTenant } from "../../../../common/tenancy/context.js";
import { platformAuditRepository } from "../repositories/platformAudit.repository.js";

/* The platform audit trail (AUD-037).

     await platformAudit.record({ actor: req.systemAdmin, client, action: "school.suspend",
       school: { id, code }, details: { reason } });

   actor: a system admin { id, email }, { cli: "user@host" } for the operator scripts,
   { system: "<job>" } for scheduled work, or null (a sign-in by someone not known yet).
   client: { ipAddress, userAgent }. details: statuses, codes, counts and the operator's own
   words; never a password, code, link or a school user's personal data.

   record() throws when the entry cannot be written: an action that cannot be accounted for
   fails rather than happening silently. recordQuietly() is for refusals (a failed sign-in
   must not turn into a 500 because the log is down). */

const actorOf = actor => {
  if (!actor) return { actorType: "ANONYMOUS", systemAdminId: null, actorLabel: null };
  if (actor.cli) return { actorType: "CLI", systemAdminId: null, actorLabel: String(actor.cli).slice(0, 200) };
  if (actor.system) return { actorType: "SYSTEM", systemAdminId: null, actorLabel: String(actor.system) };
  return { actorType: "SYSTEM_ADMIN", systemAdminId: actor.id ?? null, actorLabel: actor.email ?? null };
};

const view = row => ({
  id: row.id,
  occurredAt: row.occurredAt,
  action: row.action,
  outcome: row.outcome,
  actor: { type: row.actorType, systemAdminId: row.systemAdminId, label: row.actorLabel },
  school: row.tenantId || row.schoolCode ? { id: row.tenantId, code: row.schoolCode } : null,
  ipAddress: row.ipAddress,
  userAgent: row.userAgent,
  details: row.details
});

const record = async ({ actor, client = {}, action, outcome = "SUCCESS", school = null, details = {} }) => {
  const row = await platformAuditRepository.insert({
    action,
    outcome,
    ...actorOf(actor),
    tenantId: school?.id ?? null,
    schoolCode: school?.code ?? null,
    ipAddress: client.ipAddress ?? null,
    userAgent: client.userAgent ? String(client.userAgent).slice(0, 500) : null,
    details
  });
  return view(row);
};

export const platformAudit = {
  record,

  recordQuietly: entry =>
    record(entry).catch(error => {
      logger.error({ err: error, action: entry.action }, "Could not write the platform audit trail");
      return null;
    }),

  /* The same action in the school's own audit log, so the school sees what the platform did in
     it ("Platform: owner@example.com"). Only for an active school (its databases are closed
     otherwise); a failure is logged, the platform entry is the record that counts. */
  recordInSchool: async ({ actor, client = {}, action, school, summary, entityId }) => {
    try {
      await runInTenant(school.id, () =>
        AuditLog.create({
          tenantId: school.id,
          userId: actor?.id ? `platform:${actor.id}` : "platform",
          role: "PLATFORM",
          actor: { name: `Platform: ${actor?.email ?? actor?.cli ?? "operator"}`, role: "PLATFORM" },
          permission: `platform.${action}`,
          module: "platform",
          action: summary,
          summary,
          entityId,
          method: "POST",
          path: `/api/v1/platform/${action}`,
          statusCode: 200,
          ipAddress: client.ipAddress
        })
      );
    } catch (error) {
      logger.warn({ err: error, tenantId: school.id, action }, "Could not write the school's audit entry");
    }
  },

  list: async filters => {
    const { rows, meta } = await platformAuditRepository.list(filters);
    return { rows: rows.map(view), meta };
  }
};
