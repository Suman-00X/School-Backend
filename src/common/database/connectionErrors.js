/* Database failures that are about the connection or a time limit, not about the request:
   the request is answered 503 (try again) or 409 (someone else holds the row), never 500,
   and the process keeps serving (see http/errorHandler.middleware.js and
   observability/processGuards.js). */

/* SQLSTATE of the connection being lost or refused: 08xxx connection exceptions, 53xxx out of
   resources (too many connections), 57P01-57P03 server shut down or starting, 25P03 the
   server ended a transaction left idle (PG_IDLE_IN_TRANSACTION_TIMEOUT_MS) */
const CONNECTION_STATES = /^(08...|53...|57P0[1-3]|25P03)$/;

/* node-postgres / pg-pool errors that carry no SQLSTATE */
const DRIVER_MESSAGES = [
  "timeout exceeded when trying to connect",
  "Connection terminated",
  "connection error and is not queryable",
  "Cannot use a pool after calling end on the pool"
];

/* The error itself and its causes (drizzle wraps the driver's error in `cause`) */
const chain = error => {
  const errors = [];
  for (let current = error; current && errors.length < 4; current = current.cause) errors.push(current);
  return errors;
};

/* -> "connection" (lost, refused, no free connection), "statement-timeout", "lock-timeout",
      "deadlock", or null for any other error */
export const databaseFailure = error => {
  for (const current of chain(error)) {
    const code = typeof current?.code === "string" ? current.code : "";
    if (code === "57014") return "statement-timeout";
    if (code === "55P03") return "lock-timeout";
    if (code === "40P01") return "deadlock";
    if (CONNECTION_STATES.test(code)) return "connection";
    const message = typeof current?.message === "string" ? current.message : "";
    if (DRIVER_MESSAGES.some(text => message.includes(text))) return "connection";
  }
  return null;
};

/* A dropped connection reported as an 'error' event of a pg client (the server ended the
   session, a failover, a network reset): recoverable, the pool discards that client */
export const isLostConnection = error => databaseFailure(error) === "connection";
