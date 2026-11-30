import { badRequest } from "./errors.js";

/* Optimistic concurrency. A record's version is its `updatedAt`, as every read returns it. A
   client that edits a record sends back the version it read in If-Match ("…" quotes and W/
   optional); the write is refused with 409 VERSION_CONFLICT when the record changed since.
     If-Match: "2026-11-30T09:15:02.123Z"
   -> the version (an ISO timestamp), or undefined when none was sent ("*": any version).
   Optional for now, so older clients and scripts keep working (AR-E1-1). */
export const expectedVersion = req => {
  const header = req.get?.("If-Match");
  if (!header) return undefined;
  const value = header
    .trim()
    .replace(/^W\//, "")
    .replace(/^"(.*)"$/, "$1")
    .trim();
  if (value === "*" || value === "") return undefined;
  if (Number.isNaN(Date.parse(value))) {
    throw badRequest('If-Match must be the record\'s updatedAt as it was read, e.g. "2026-11-30T09:15:02.123Z"');
  }
  return value;
};
