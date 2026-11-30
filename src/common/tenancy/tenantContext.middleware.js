import { holdCurrentTenant, runInTenant } from "./context.js";

/* The rest of the request runs in the school's databases. next() returns before the
   response is sent, so the school's connections stay counted as in use until the response
   ends (they are never closed under a running request). */
const enter = (tenantId, res, next) =>
  runInTenant(tenantId, () => {
    res.once("close", holdCurrentTenant());
    next();
  });

/* After authentication: the signed-in user's school */
export const tenantContext = (req, res, next) => enter(req.context.tenantId, res, next);

/* Public routes that name their school in the URL (e.g. a payment gateway's webhook) */
export const tenantFromParam = param => (req, res, next) => enter(req.params[param], res, next);
