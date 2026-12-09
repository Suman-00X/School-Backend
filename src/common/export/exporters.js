import { PassThrough } from "node:stream";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { csvQuote } from "./csv.js";
import { useUnicodeFonts } from "./fonts.js";
import { readableDates } from "../utils/format.util.js";

/* Tabular exports. `columns` = [{ key, header, width?, value?(row), labels?, type? }]
   labels: a code column ("STUDENT", "PICKUP_ONLY") written as words: the map's label, else
     the code in sentence case ("Pickup only"); `true` for sentence case only (P6)
   type: "text" keeps an ISO date ("2026-12-09") as text in a spreadsheet; otherwise such a
     value becomes a real date cell there (CSV keeps ISO dates, which spreadsheets read) */

const CODE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
export const codeLabel = (value, labels = {}) =>
  labels[value] ??
  (typeof value === "string" && CODE.test(value)
    ? value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, " ")
    : value);

const cellValue = (row, column) => {
  const value = column.value ? column.value(row) : row[column.key];
  if (value === null || value === undefined) return "";
  return column.labels ? codeLabel(value, column.labels === true ? {} : column.labels) : value;
};

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
/* "2026-12-09" -> that calendar day as a spreadsheet date (midnight UTC, which is how the
   spreadsheet library writes date serials, so no time zone shifts the day) */
const dateCell = value => {
  const match = typeof value === "string" ? DATE_ONLY.exec(value) : null;
  return match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null;
};

/* A worksheet name from a file name: at most 31 characters, none of \ / ? * [ ] :, cut at a
   word rather than mid-word, without the dates the file name carries (they are in the title).
   "fee-collections-2026-04-01-to-2026-12-09" -> "Fee collections" */
export const sheetNameOf = name => {
  const words = String(name ?? "")
    .replace(/\d{4}-\d{2}-\d{2}(-to-\d{4}-\d{2}-\d{2})?/g, " ")
    .replace(/[\\/?*[\]:]/g, " ")
    /* a dash joining words is a space; one inside "2026-27" or "10-A" stays */
    .replace(/(?<=[a-z])-|-(?=[a-z])|_/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s-]+|[\s-]+$/g, "");
  if (!words) return "Sheet1";
  let short = words;
  if (short.length > 31) {
    const cut = short.slice(0, 31);
    short = short[31] === " " || !cut.includes(" ") ? cut : cut.slice(0, cut.lastIndexOf(" "));
  }
  return short.charAt(0).toUpperCase() + short.slice(1);
};

/* A plain negative number (-500, -12.50): a spreadsheet reads it as a number, not a formula */
const PLAIN_NEGATIVE = /^-\d+(\.\d+)?$/;

/* Rows written between pauses (AUD-084): a long export lets other requests run in between */
const CHUNK_ROWS = 500;
const pause = () => new Promise(resolve => setImmediate(resolve));

/* Formula-like cells are prefixed to prevent spreadsheet injection. Plain negative numbers
   (a refund, an adjustment) stay numbers (AR-INT3-1). */
const csvCell = value => {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !PLAIN_NEGATIVE.test(text)) text = `'${text}`;
  return csvQuote(text);
};
const csvLine = values => `${values.map(csvCell).join(",")}\r\n`;
const csvRow = (row, columns) => csvLine(columns.map(c => cellValue(row, c)));

/* RFC 4180 CSV, as one string */
export const toCsv = (rows, columns) =>
  `\uFEFF${csvLine(columns.map(c => c.header))}${rows.map(row => csvRow(row, columns)).join("")}`;

/* -> false once the stream is closed (the client went away): stop writing */
const writeOrWait = async (stream, text) => {
  if (stream.destroyed || stream.writableEnded) return false;
  if (stream.write(text)) return true;
  await new Promise(resolve => {
    const done = () => {
      stream.off("drain", done);
      stream.off("close", done);
      resolve();
    };
    stream.on("drain", done);
    stream.on("close", done);
  });
  return !stream.destroyed;
};

/* CSV written to a stream (an HTTP response) a chunk of rows at a time, waiting while the
   client reads, instead of building the whole file first */
export const writeCsv = async (stream, rows, columns) => {
  if (!(await writeOrWait(stream, `\uFEFF${csvLine(columns.map(c => c.header))}`))) return;
  for (let i = 0; i < rows.length; i += CHUNK_ROWS) {
    const text = rows
      .slice(i, i + CHUNK_ROWS)
      .map(row => csvRow(row, columns))
      .join("");
    if (!(await writeOrWait(stream, text))) return;
    await pause();
  }
  stream.end();
};

/* A spreadsheet written to a stream (an HTTP response) a chunk of rows at a time (AUD-084) */
export const writeXlsx = async (stream, rows, columns, { sheetName = "Sheet1", title } = {}) => {
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: true, created: new Date() });
  /* Columns and the frozen header are written before the first row */
  const sheet = workbook.addWorksheet(sheetNameOf(sheetName), {
    views: [{ state: "frozen", ySplit: title ? 3 : 1 }]
  });
  sheet.columns = columns.map(c => ({ width: c.width ?? Math.min(30, Math.max(12, String(c.header).length + 4)) }));
  if (title) {
    /* The title reads like the app ("as of 9 Dec 2026"); cells keep their machine values */
    const titleRow = sheet.addRow([readableDates(title)]);
    titleRow.font = { bold: true, size: 14 };
    titleRow.commit();
    sheet.addRow([]).commit();
  }
  const header = sheet.addRow(columns.map(c => c.header));
  header.font = { bold: true };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF7" } };
  header.alignment = { wrapText: true, vertical: "top" };
  header.commit();
  for (let i = 0; i < rows.length; i += CHUNK_ROWS) {
    if (stream.destroyed) return;
    for (const row of rows.slice(i, i + CHUNK_ROWS)) {
      const values = columns.map(c => cellValue(row, c));
      const dates = values.map((value, index) => (columns[index].type === "text" ? null : dateCell(value)));
      const added = sheet.addRow(values.map((value, index) => dates[index] ?? value));
      dates.forEach((date, index) => {
        if (date) added.getCell(index + 1).numFmt = "dd mmm yyyy";
      });
      added.commit();
    }
    await pause();
  }
  sheet.commit();
  /* Done when the stream has taken everything, or the client went away */
  await Promise.race([workbook.commit(), new Promise(resolve => stream.once("close", resolve))]);
};

/* The same spreadsheet as one Buffer */
export const toXlsx = async (rows, columns, options = {}) => {
  const out = new PassThrough();
  const chunks = [];
  out.on("data", chunk => chunks.push(chunk));
  await writeXlsx(out, rows, columns, options);
  return Buffer.concat(chunks);
};

/* Build a PDF with pdfkit: renderPdf(doc => { doc.text("Hello") }) -> Buffer.
   Unicode fonts are set up for every document (fonts.js). */
export const renderPdf = (draw, options = {}) =>
  new Promise((resolve, reject) => {
    const doc = useUnicodeFonts(new PDFDocument({ size: "A4", margin: 40, ...options }));
    const chunks = [];
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    try {
      draw(doc);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });

export const EXPORT_FORMATS = {
  csv: { contentType: "text/csv; charset=utf-8", extension: "csv" },
  xlsx: { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", extension: "xlsx" },
  pdf: { contentType: "application/pdf", extension: "pdf" }
};

/* Send a generated file as a download. Every generated download (spreadsheets, PDFs: report
   cards, payslips, receipts, certificates, government files) is recorded in the audit trail:
   who, which file with the request's filters, how many rows for a table; never the content
   (AR-C2A-5). A handler that recorded the read more precisely keeps its own entry. */
const downloadHeaders = (res, fileName, format) => {
  const { contentType, extension } = EXPORT_FORMATS[format];
  res.status(200);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(`${fileName}.${extension}`)}"`);
  res.setHeader("Cache-Control", "no-store");
};

export const sendFile = (res, { buffer, fileName, format }) => {
  res.locals.auditRead ??= { access: "EXPORT", summary: `${fileName}.${format}` };
  downloadHeaders(res, fileName, format);
  return res.send(buffer);
};

/* rows + columns + format -> download (recorded with its row count, see sendFile), streamed
   to the client a chunk of rows at a time (AUD-084) */
export const sendTable = async (res, { rows, columns, format, fileName, title, sheetName = fileName }) => {
  const kind = format === "xlsx" ? "xlsx" : "csv";
  res.locals.auditRead ??= { access: "EXPORT", summary: `${fileName}.${kind}`, count: rows.length };
  downloadHeaders(res, fileName, kind);
  if (kind === "xlsx") await writeXlsx(res, rows, columns, { sheetName, title });
  else await writeCsv(res, rows, columns);
};
