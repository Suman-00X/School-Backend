/* How a signed download is served (AUD-130). A file's type was declared by whoever uploaded
   it, so the browser is never asked to render it on the API's origin, except for types that
   cannot run script: PDFs and raster images, and only for links without a file name (a
   school logo shown in an <img>). Everything else is an attachment. */

/* Shown inline when the link has no file name */
export const INLINE_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/* "Image/PNG; charset=x" -> "image/png"; anything that is not a plain type -> octet-stream */
export const plainType = type => {
  const base = String(type ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  return MIME.test(base) ? base : "application/octet-stream";
};

/* -> { contentType, disposition, inline } for a grant { contentType?, fileName? } */
export const dispositionFor = ({ contentType, fileName } = {}) => {
  const type = plainType(contentType);
  const inline = !fileName && INLINE_TYPES.has(type);
  if (inline) return { contentType: type, disposition: "inline", inline };
  const name = fileName ? `; filename="${encodeURIComponent(fileName)}"` : "";
  return { contentType: type, disposition: `attachment${name}`, inline };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* A school's files are stored under "<tenantId>/…" -> that id, or null (platform files) */
export const schoolOfKey = key => {
  const [first] = String(key ?? "").split("/");
  return UUID.test(first) ? first.toLowerCase() : null;
};
