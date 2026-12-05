/* RFC 4180 quoting for one CSV cell: quoted (inner quotes doubled) when it holds a comma, a
   quote or a line break, otherwise as it is. Shared by the exports, the import templates and
   the school archive (AUD-150). */
export const csvQuote = text => (/[",\r\n]/.test(text) ? `"${String(text).replace(/"/g, '""')}"` : text);
