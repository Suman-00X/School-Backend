import env from "../config/env.config.js";
import { cache } from "../cache/cache.js";
import { unauthorized } from "../http/errors.js";
import { runInTenant } from "../tenancy/context.js";

/* Live account check on every authenticated request (AUD-042).

   An access token carries the role it was issued with and lives ACCESS_TOKEN_TTL_SECONDS.
   Changes made through the API end tokens at once (revocation markers), but a role or status
   changed in the database by other means would otherwise reach live tokens only when they
   expire. So each request also compares the token with the account as stored: status ACTIVE,
   not deleted, same role. The account's state is cached per user for
   ACCOUNT_STATE_TTL_SECONDS (default 30; 0 reads the database on every request) and the
   cached copy is dropped when the API changes the account (forgetAccountState).

   It also stands in for the revocation markers when the shared cache is down: the session's
   own row is then read from the database (revoked, expired or missing: 401), so a Redis
   outage neither lets a signed-out token through nor turns every request into an error.

   The accounts and sessions live in modules, so the application registers how to read them
   (src/routes.js) and the framework never imports module code:

     registerAccountStateResolver({
       account: (ctx, userId) => ({ role, status, isActive }) | null,
       sessionLive: (ctx, sessionId) => boolean
     }); */

let resolver = null;

export const registerAccountStateResolver = fns => {
  resolver = fns;
};

const stateKey = (tenantId, userId) => `auth:account:${tenantId}:${userId}:state`;

/* Call after changing an account's role or status */
export const forgetAccountState = (tenantId, userId) => cache.del(stateKey(tenantId, userId));

const ended = () => unauthorized("Your session has ended. Please sign in again.");

const readAccount = payload =>
  runInTenant(payload.tenantId, () => resolver.account({ tenantId: payload.tenantId, role: "SYSTEM" }, payload.userId));

/* payload: a verified access token. Throws 401 when the account no longer matches it. */
export const assertAccountLive = async payload => {
  if (!resolver) return;
  const ttl = env.auth.accountStateTtlSeconds;
  const state = ttl
    ? await cache.wrap(
        stateKey(payload.tenantId, payload.userId),
        ttl,
        async () => (await readAccount(payload)) ?? null
      )
    : await readAccount(payload);
  if (!state || !state.isActive || state.status !== "ACTIVE" || state.role !== payload.role) throw ended();
};

/* The shared cache could not answer whether the session was revoked: ask the database */
export const assertSessionLive = async payload => {
  if (!resolver?.sessionLive) throw ended();
  const live = await runInTenant(payload.tenantId, () =>
    resolver.sessionLive({ tenantId: payload.tenantId, role: "SYSTEM" }, payload.sid)
  );
  if (!live) throw ended();
};
