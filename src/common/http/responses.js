/* The single success envelope:
   { success: true, message, data, meta? }
   The message is also kept for the audit trail, as the entry's human summary. Calendar dates
   in it read as everywhere else, "9 Dec 2026", never "2026-12-09" (D-90). */
import { readableDates } from "../utils/format.util.js";

const send = (res, status, text, data = null, meta) => {
  const message = readableDates(text);
  res.locals.summary = message;
  return res.status(status).json({ success: true, message, data, ...(meta && { meta }) });
};

export const ok = (res, data, message = "Request successful") => {
  if (data?.id) res.locals.entityId = data.id;
  return send(res, 200, message, data);
};

export const created = (res, data, message = "Created successfully") => {
  if (data?.id) res.locals.entityId = data.id;
  return send(res, 201, message, data);
};

/* `result` is { rows, meta } from a repository list */
export const paginated = (res, result, message = "Request successful") =>
  send(res, 200, message, result.rows, result.meta);

/* A report whose rows come a page at a time: its summary in `data`, the page in `meta` */
export const okPage = (res, data, meta, message = "Request successful") => send(res, 200, message, data, meta);

/* Soft deletes and other actions with nothing to return */
export const done = (res, message) => send(res, 200, message, null);

/* 202: accepted for processing (background work, or an answer that must not reveal more) */
export const accepted = (res, data, message) => send(res, 202, message, data);
