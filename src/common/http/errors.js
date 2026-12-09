/* Errors carrying an HTTP status and a machine-readable code.
   Throw them anywhere; the error handler turns them into responses. */
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const ERROR_CODES = Object.freeze({
  BAD_REQUEST: "BAD_REQUEST",
  VALIDATION_ERROR: "VALIDATION_ERROR",
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  /* 409: the record changed after the client read it (optimistic concurrency) */
  VERSION_CONFLICT: "VERSION_CONFLICT",
  UNPROCESSABLE_ENTITY: "UNPROCESSABLE_ENTITY",
  TOO_MANY_REQUESTS: "TOO_MANY_REQUESTS",
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
  /* 409: results have report cards still waiting for marks; publish again with allowIncomplete */
  RESULTS_INCOMPLETE: "RESULTS_INCOMPLETE",
  /* 403: the school's access is suspended by the platform (AUD-038) */
  SCHOOL_SUSPENDED: "SCHOOL_SUSPENDED",
  INTERNAL_ERROR: "INTERNAL_ERROR"
});

/* Malformed request (bad JSON, bad header) */
export const badRequest = message => new AppError(400, ERROR_CODES.BAD_REQUEST, message);

/* Input failed schema validation */
export const validationError = (message, details) => new AppError(400, ERROR_CODES.VALIDATION_ERROR, message, details);

export const unauthorized = (message = "Authentication required") =>
  new AppError(401, ERROR_CODES.UNAUTHORIZED, message);

export const forbidden = (message = "You do not have permission to perform this action") =>
  new AppError(403, ERROR_CODES.FORBIDDEN, message);

/* The school's access is suspended: told to someone who signed in correctly or holds a token,
   instead of "incorrect password" (AUD-038) */
export const SCHOOL_SUSPENDED_MESSAGE = "This school's access is suspended — contact your school office.";
export const schoolSuspended = () => new AppError(403, ERROR_CODES.SCHOOL_SUSPENDED, SCHOOL_SUSPENDED_MESSAGE);

/* notFound("Class") -> "Class not found" */
export const notFound = (entity = "Resource") => new AppError(404, ERROR_CODES.NOT_FOUND, `${entity} not found`);

export const conflict = message => new AppError(409, ERROR_CODES.CONFLICT, message);

export const STALE_VERSION_MESSAGE =
  "Someone else changed this record after you opened it, so your changes were not saved. Reload it to see the current version, then make your changes again.";

/* The record changed after the client read it (its version, `updatedAt`, is not the one the
   client sent): nothing was written. details: [{ field: "version", message, current }], where
   `current` is the record as it is now (null when it is gone), so the client can show it. */
export const staleVersion = (current, { message = STALE_VERSION_MESSAGE, details } = {}) =>
  new AppError(
    409,
    ERROR_CODES.VERSION_CONFLICT,
    message,
    details ?? [{ field: "version", message: "is not the record's current version", current: current ?? null }]
  );

export const tooManyRequests = message => new AppError(429, ERROR_CODES.TOO_MANY_REQUESTS, message);

/* Well-formed input that breaks a business rule */
export const unprocessable = message => new AppError(422, ERROR_CODES.UNPROCESSABLE_ENTITY, message);

/* A well-formed value that breaks a rule, reported on its field so forms can show it there:
   invalidField("dueDate", "must be on or before 2027-03-31, when 2026-27 ends") -> 422 */
export const invalidField = (field, message) =>
  new AppError(422, ERROR_CODES.VALIDATION_ERROR, `${field} ${message}`, [{ location: "body", field, message }]);

/* Something the server depends on is not set up or not reachable */
export const serviceUnavailable = message => new AppError(503, ERROR_CODES.SERVICE_UNAVAILABLE, message);
