import { createHash } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "../database/postgres.js";
import { idempotencyKeys } from "../database/platform.schema.js";
import { logger } from "../logging/logger.js";
import { AppError, ERROR_CODES, conflict, validationError } from "./errors.js";

/* Idempotency-Key for writes that must not happen twice (money moving).

     router.post("/:invoiceId/payments", authorize(can.collect), validate(rules.x),
       idempotent("finance.payments.recordOffline"), controller.recordOffline);

   A client sends `Idempotency-Key: <uuid>`, one per submission, and the same key again when
   it retries. Keys are per school, user and operation, and live IDEMPOTENCY_TTL_HOURS.
   - The middleware answers a repeat whose response is stored with that response (status and
     body, header Idempotent-Replayed: true), and refuses a key used before for a different
     request (422). Without the header nothing changes.
   - The service claims the key inside the transaction of the write (claimIdempotencyKey):
     a concurrent repeat waits for the first to commit, then gets the first's resource back;
     if the first rolls back (it failed), the repeat runs as new. completeIdempotencyKey
     records the resource the write produced, in the same transaction.
   - The response is stored after it is sent (2xx only: a refused request may be retried). */

export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_TTL_HOURS = 24;
/* Printable ASCII without spaces (a UUID, ULID or similar) */
const KEY_PATTERN = /^[\x21-\x7e]{8,255}$/;

const expiry = () => new Date(Date.now() + IDEMPOTENCY_TTL_HOURS * 60 * 60 * 1000);

/* JSON with object keys sorted, so the same request always gives the same fingerprint */
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonical(value[key])])
    );
  }
  return value;
};

const fingerprintOf = req =>
  createHash("sha256")
    .update(JSON.stringify(canonical({ params: req.params ?? {}, body: req.body ?? {} })))
    .digest("hex");

const keyReused = () =>
  new AppError(
    422,
    ERROR_CODES.UNPROCESSABLE_ENTITY,
    `This ${IDEMPOTENCY_HEADER} was already used for a different request. Send a new key for a new request.`
  );

const whereKey = (tenantId, claim) =>
  and(
    eq(idempotencyKeys.tenantId, tenantId),
    eq(idempotencyKeys.userId, claim.userId),
    eq(idempotencyKeys.scope, claim.scope),
    eq(idempotencyKeys.key, claim.key)
  );

const findLive = async (tenantId, claim, dbc = db) => {
  const [row] = await dbc
    .select()
    .from(idempotencyKeys)
    .where(and(whereKey(tenantId, claim), sql`${idempotencyKeys.expiresAt} > now()`));
  return row ?? null;
};

/* After the response: keep it with the key (a key no service claimed is inserted here) */
const storeResponse = (tenantId, claim, status, body) =>
  db
    .insert(idempotencyKeys)
    .values({
      tenantId,
      userId: claim.userId,
      scope: claim.scope,
      key: claim.key,
      fingerprint: claim.fingerprint,
      responseStatus: status,
      responseBody: body,
      expiresAt: expiry()
    })
    .onConflictDoUpdate({
      target: [idempotencyKeys.tenantId, idempotencyKeys.userId, idempotencyKeys.scope, idempotencyKeys.key],
      set: { responseStatus: status, responseBody: body },
      setWhere: sql`${idempotencyKeys.responseStatus} IS NULL AND ${idempotencyKeys.fingerprint} = ${claim.fingerprint}`
    });

/* Route guard, after validate(): sets req.idempotency = { scope, key, userId, fingerprint }
   (null without the header) for the controller to hand to its service */
export const idempotent = scope => {
  const middleware = async (req, res, next) => {
    req.idempotency = null;
    const key = req.get(IDEMPOTENCY_HEADER);
    if (key === undefined) return next();
    if (!KEY_PATTERN.test(key)) {
      throw validationError(`Invalid request: ${IDEMPOTENCY_HEADER} must be 8 to 255 printable characters`, [
        { location: "headers", field: IDEMPOTENCY_HEADER, message: "must be 8 to 255 printable characters" }
      ]);
    }
    const { tenantId, userId } = req.context;
    const claim = { scope, key, userId, fingerprint: fingerprintOf(req) };

    const stored = await findLive(tenantId, claim);
    if (stored && stored.fingerprint !== claim.fingerprint) throw keyReused();
    if (stored?.responseStatus) {
      res.set("Idempotent-Replayed", "true");
      /* Nothing changed: no second audit entry */
      res.locals.skipAudit = true;
      return res.status(stored.responseStatus).json(stored.responseBody);
    }

    req.idempotency = claim;
    const json = res.json.bind(res);
    res.json = body => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        storeResponse(tenantId, claim, res.statusCode, body).catch(error =>
          logger.warn({ err: error, scope, tenantId }, "Could not store an idempotent response")
        );
      }
      return json(body);
    };
    return next();
  };
  middleware.__idempotency = scope;
  return middleware;
};

/* In the write's transaction, before writing. -> null without a key; { fresh: true, id } to
   go ahead; { fresh: false, resourceId } when the key's request already happened (return
   that resource instead of writing). Throws 422 for a key used with a different request. */
export const claimIdempotencyKey = async (tenantId, claim, tx) => {
  if (!claim) return null;
  const [inserted] = await tx
    .insert(idempotencyKeys)
    .values({
      tenantId,
      userId: claim.userId,
      scope: claim.scope,
      key: claim.key,
      fingerprint: claim.fingerprint,
      expiresAt: expiry()
    })
    /* An expired key starts over; a live one (committed by an earlier or concurrent request,
       which this waits for) is left as it is */
    .onConflictDoUpdate({
      target: [idempotencyKeys.tenantId, idempotencyKeys.userId, idempotencyKeys.scope, idempotencyKeys.key],
      set: {
        fingerprint: claim.fingerprint,
        resourceId: null,
        responseStatus: null,
        responseBody: null,
        createdAt: sql`now()`,
        expiresAt: expiry()
      },
      setWhere: sql`${idempotencyKeys.expiresAt} <= now()`
    })
    .returning({ id: idempotencyKeys.id });
  if (inserted) return { fresh: true, id: inserted.id };

  const existing = await findLive(tenantId, claim, tx);
  if (!existing) throw conflict("A request with this Idempotency-Key is being processed. Try again shortly.");
  if (existing.fingerprint !== claim.fingerprint) throw keyReused();
  if (!existing.resourceId)
    throw conflict("A request with this Idempotency-Key is being processed. Try again shortly.");
  return { fresh: false, resourceId: existing.resourceId };
};

/* In the same transaction, after the write: what the key's request produced */
export const completeIdempotencyKey = async (claimed, resourceId, tx) => {
  if (!claimed?.fresh) return;
  await tx.update(idempotencyKeys).set({ resourceId }).where(eq(idempotencyKeys.id, claimed.id));
};

/* Daily housekeeping, per school */
export const purgeExpiredIdempotencyKeys = async tenantId => {
  const removed = await db
    .delete(idempotencyKeys)
    .where(and(eq(idempotencyKeys.tenantId, tenantId), lt(idempotencyKeys.expiresAt, new Date())))
    .returning({ id: idempotencyKeys.id });
  return { removed: removed.length };
};
