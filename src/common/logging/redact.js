import pino from "pino";

/* What may go into the application log and the access log (AUD-040): paths without their
   query strings (search terms, emails, tokens) and with credentials in the path replaced,
   errors without the values of a failed query. */

/* Paths whose last segment is a credential (signed download links) */
const SECRET_PATHS = [/^(\/files\/signed\/)[^/]+/];

/* "/files/signed/<token>?x=1" -> "/files/signed/[redacted]" */
export const safePath = url => {
  const path = (typeof url === "string" ? url : "").split(/[?#]/)[0];
  return SECRET_PATHS.reduce((p, pattern) => p.replace(pattern, "$1[redacted]"), path);
};

/* Referers can carry tokens in their query (e.g. /set-password?token=…): keep origin + path */
export const withoutQuery = url => (typeof url === "string" ? url.split(/[?#]/)[0] : undefined);

/* Database errors carry the query's parameters ("Failed query: … params: Asha,asha@x.in"),
   i.e. personal data: keep the query's shape, drop the values */
export const withoutParams = text =>
  typeof text === "string" ? text.replace(/params:[\s\S]*?(?=\n\s+at |$)/i, "params: [removed]") : text;

/* PostgreSQL's detail quotes the row: "Key (email)=(asha@x.in) already exists.",
   "Failing row contains (…)" */
const withoutValues = text =>
  typeof text === "string"
    ? text
        .replace(/\)=\([\s\S]*?\)(?= |\.|$)/g, ")=([removed])")
        .replace(/row contains \([\s\S]*\)/i, "row contains ([removed])")
    : text;

const scrub = (serialized, depth = 0) => {
  if (!serialized || typeof serialized !== "object" || depth > 5) return serialized;
  const out = { ...serialized };
  if ("message" in out) out.message = withoutParams(out.message);
  if ("stack" in out) out.stack = withoutParams(out.stack);
  if ("detail" in out) out.detail = withoutValues(out.detail);
  if ("params" in out) out.params = "[removed]";
  if ("parameters" in out) out.parameters = "[removed]";
  if (out.cause) out.cause = scrub(out.cause, depth + 1);
  return out;
};

/* pino's error serializer, then the values taken out (message, stack, params, cause) */
export const errSerializer = error => scrub(pino.stdSerializers.err(error));
