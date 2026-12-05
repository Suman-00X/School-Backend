import { permissionOn } from "../tenancy/moduleSwitches.js";
import { findPermission } from "./catalogue.js";

/* Permissions a user holds beyond their role (operator roles, module ownership).
   A module implements the resolver and the application registers it at start-up,
   so the framework never imports module code:

     registerGrantsResolver(ctx => ["transport.routes.read", ...]);

   The resolver runs at most once per request context; it owns its caching. */

let resolver = null;
const NONE = new Set();
const loaded = new WeakMap();

export const registerGrantsResolver = fn => {
  resolver = fn;
};

/* A school's changes to the built-in role of the signed-in user: permission keys taken from
   the role and keys added to it (role policies, administration/access, AR-C2A-4). Registered
   at start-up like the grants resolver: ctx => ({ removed: [keys], added: [keys] }). */
let policyResolver = null;
const NO_POLICY = Object.freeze({ removed: NONE, added: NONE });
const policies = new WeakMap();

export const registerRolePolicyResolver = fn => {
  policyResolver = fn;
};

/* -> Promise<{ removed: Set, added: Set }>, memoised on the request context */
export const rolePolicyOf = ctx => {
  if (!policyResolver || !ctx?.tenantId || !ctx?.role) return Promise.resolve(NO_POLICY);
  let policy = policies.get(ctx);
  if (!policy) {
    policy = Promise.resolve(policyResolver(ctx)).then(({ removed = [], added = [] } = {}) => ({
      removed: new Set(removed),
      added: new Set(added)
    }));
    policies.set(ctx, policy);
  }
  return policy;
};

/* -> Promise<Set<permission key>>, memoised on the request context */
export const grantsOf = ctx => {
  if (!resolver || !ctx?.tenantId || !ctx?.userId) return Promise.resolve(NONE);
  let grants = loaded.get(ctx);
  if (!grants) {
    grants = Promise.resolve(resolver(ctx)).then(keys => new Set(keys));
    loaded.set(ctx, grants);
  }
  return grants;
};

/* Whether the user may do this: the permission's module is switched on in the school, and their role holds it (its built-in list, less what the school's
   role policy takes away, plus what the policy adds), or a grant gives it (an operator role or
   module ownership is given to a person on purpose, so a policy does not take it away).
   Self-service permissions follow the role only. Takes a permission or its key. */
export const hasPermission = async (ctx, permission) => {
  const entry = typeof permission === "string" ? findPermission(permission) : permission;
  if (!entry?.key) throw new Error(`hasPermission(): unknown permission ${permission}`);
  if (!(await permissionOn(ctx, entry))) return false;
  if (entry.selfService) return entry.roles.includes(ctx?.role);
  const policy = await rolePolicyOf(ctx);
  if (entry.roles.includes(ctx?.role) ? !policy.removed.has(entry.key) : policy.added.has(entry.key)) return true;
  return (await grantsOf(ctx)).has(entry.key);
};
