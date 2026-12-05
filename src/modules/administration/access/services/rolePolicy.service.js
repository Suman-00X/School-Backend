import { and, eq } from "drizzle-orm";
import { cache } from "../../../../common/cache/cache.js";
import { findPermission, listPermissions } from "../../../../common/auth/catalogue.js";
import { ALL_ROLES, ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";
import { db } from "../../../../common/database/postgres.js";
import { unprocessable } from "../../../../common/http/errors.js";
import { ACCESS_MODULES } from "../../shared/constants/access.constants.js";
import { rolePolicies } from "../models/rolePolicy.schema.js";
import { groupByModule } from "./catalogue.service.js";
import { accessGrants } from "./grants.service.js";

/* Role policies (AR-C2A-4): a school's changes to its built-in employee roles.
   - Which roles: every employee role but ADMIN (the administrator always holds everything).
   - Remove: any permission the role holds by default, except self-service ones, those every
     role holds (sign-in basics, own profile) and those of the add-on module the role owns
     (an owner runs its module whole, D-67).
   - Add, from an allowlist: a permission some other employee role (not only ADMIN) holds by
     default, of a core module, never owner-only, admin-only or self-service, and never one
     that administers access, accounts, settings or the platform. Add-on modules (library,
     transport, hostel, hr, inventory, helpdesk) give their permissions through operator roles.
   The rules are applied again whenever a policy is read, so a policy saved under older rules
   or listing a key that has since left the catalogue grants nothing it should not.
   Cached under the school's access version (bumped on every change, like grants). */

export const POLICY_ROLES = ROLE_GROUPS.ALL_EMPLOYEES.filter(role => role !== ROLES.ADMIN);

const NEVER_ADDED_PREFIXES = [
  "auth.",
  "platform.",
  "administration.access.",
  "administration.settings.",
  "users.accounts.",
  "users.staff.create",
  "users.staff.update",
  "users.staff.deactivate"
];

const everyRole = entry => ALL_ROLES.every(role => entry.roles.includes(role));

export const policyRemovable = (entry, role) =>
  Boolean(
    entry &&
    POLICY_ROLES.includes(role) &&
    entry.roles.includes(role) &&
    !entry.selfService &&
    !everyRole(entry) &&
    ACCESS_MODULES[entry.module]?.ownerRole !== role
  );

export const policyAddable = (entry, role) =>
  Boolean(
    entry &&
    POLICY_ROLES.includes(role) &&
    !entry.roles.includes(role) &&
    !entry.selfService &&
    !entry.adminOnly &&
    !entry.ownerOnly &&
    !ACCESS_MODULES[entry.module] &&
    entry.roles.some(other => other !== ROLES.ADMIN) &&
    !NEVER_ADDED_PREFIXES.some(prefix => entry.key.startsWith(prefix))
  );

const EMPTY = Object.freeze({ removed: [], added: [] });
const TTL_SECONDS = 300;
const policyKey = (tenantId, version, role) => `tenant:${tenantId}:access:v${version}:policy:${role}`;

const findRow = (tenantId, role) =>
  db.query.rolePolicies.findFirst({
    where: and(eq(rolePolicies.tenantId, tenantId), eq(rolePolicies.role, role), eq(rolePolicies.isActive, true))
  });

/* The keys of a stored row that the rules still allow */
const effective = (row, role) =>
  row
    ? {
        removed: row.removed.filter(key => policyRemovable(findPermission(key), role)),
        added: row.added.filter(key => policyAddable(findPermission(key), role))
      }
    : EMPTY;

export const rolePolicyService = {
  /* { removed, added } in force for a role of a school (cached) */
  forRole: async (tenantId, role) => {
    if (!tenantId || !POLICY_ROLES.includes(role)) return EMPTY;
    const version = (await cache.get(accessGrants.versionKey(tenantId))) ?? 0;
    return cache.wrap(policyKey(tenantId, version, role), TTL_SECONDS, async () =>
      effective(await findRow(tenantId, role), role)
    );
  },

  /* The resolver registered with common/auth/grants.js: the signed-in role's policy */
  resolve: ctx => rolePolicyService.forRole(ctx?.tenantId, ctx?.role),

  /* Every policy role with its changes */
  list: async ctx =>
    Promise.all(
      POLICY_ROLES.map(async role => {
        const row = await findRow(ctx.tenantId, role);
        return { role, ...effective(row, role), updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null };
      })
    ),

  /* One role: its changes and the catalogue as an editor needs it (what the role holds by
     default and now, what may be removed or added) */
  get: async (ctx, role) => {
    const row = await findRow(ctx.tenantId, role);
    const policy = effective(row, role);
    const removed = new Set(policy.removed);
    const added = new Set(policy.added);
    const entries = listPermissions().filter(entry => entry.roles.includes(role) || policyAddable(entry, role));
    return {
      role,
      removed: policy.removed,
      added: policy.added,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
      modules: groupByModule(entries, entry => {
        const byDefault = entry.roles.includes(role);
        return {
          key: entry.key,
          action: entry.action,
          label: entry.label,
          byDefault,
          held: byDefault ? !removed.has(entry.key) : added.has(entry.key),
          removable: byDefault && policyRemovable(entry, role),
          addable: !byDefault && policyAddable(entry, role)
        };
      })
    };
  },

  /* Replace a role's changes (both lists empty = back to the defaults). Every key must be
     known and allowed for the role; nothing is saved otherwise. */
  set: async (ctx, role, { removed, added }) => {
    if (!POLICY_ROLES.includes(role)) throw unprocessable(`The ${role} role has no policy`);
    const refused = [
      ...removed
        .filter(key => !policyRemovable(findPermission(key), role))
        .map(key => `${key} cannot be removed from ${role}`),
      ...added.filter(key => !policyAddable(findPermission(key), role)).map(key => `${key} cannot be added to ${role}`)
    ];
    if (refused.length) throw unprocessable(refused.slice(0, 5).join("; ") + (refused.length > 5 ? "; ..." : ""));

    const values = { removed: [...new Set(removed)].sort(), added: [...new Set(added)].sort(), updatedBy: ctx.userId };
    const current = await findRow(ctx.tenantId, role);
    if (current) {
      await db.update(rolePolicies).set(values).where(eq(rolePolicies.id, current.id));
    } else {
      await db.insert(rolePolicies).values({ tenantId: ctx.tenantId, role, ...values });
    }
    await accessGrants.invalidate(ctx.tenantId);
    return rolePolicyService.get(ctx, role);
  }
};
