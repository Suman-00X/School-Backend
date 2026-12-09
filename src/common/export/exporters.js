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

/* RFC 4180 CSV; formula-like cells are prefixed to prevent spreadsheet injection. Plain
   negative numbers (a refund, an adjustment) stay numbers (AR-INT3-1). */
export const toCsv = (rows, columns) => {
  const escape = value => {
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text) && !PLAIN_NEGATIVE.test(text)) text = `'${text}`;
    return csvQuote(text);
  };
  const lines = [columns.map(c => escape(c.header)).join(",")];
  for (const row of rows) lines.push(columns.map(c => escape(cellValue(row, c))).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
};

export const toXlsx = async (rows, columns, { sheetName = "Sheet1", title } = {}) => {
  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(sheetNameOf(sheetName));
  if (title) {
    /* The title reads like the app ("as of 9 Dec 2026"); cells keep their machine values */
    sheet.addRow([readableDates(title)]).font = { bold: true, size: 14 };
    sheet.addRow([]);
  }
  const header = sheet.addRow(columns.map(c => c.header));
  header.font = { bold: true };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF7" } };
  header.alignment = { wrapText: true, vertical: "top" };
  for (const row of rows) {
    const values = columns.map(c => cellValue(row, c));
    const dates = values.map((value, index) => (columns[index].type === "text" ? null : dateCell(value)));
    const added = sheet.addRow(values.map((value, index) => dates[index] ?? value));
    dates.forEach((date, index) => {
      if (date) added.getCell(index + 1).numFmt = "dd mmm yyyy";
    });
  }
  columns.forEach((c, index) => {
    sheet.getColumn(index + 1).width = c.width ?? Math.min(30, Math.max(12, String(c.header).length + 4));
  });
  sheet.views = [{ state: "frozen", ySplit: title ? 3 : 1 }];
  return Buffer.from(await workbook.xlsx.writeBuffer());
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
export const sendFile = (res, { buffer, fileName, format }) => {
  res.locals.auditRead ??= { access: "EXPORT", summary: `${fileName}.${format}` };
  const { contentType, extension } = EXPORT_FORMATS[format];
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(`${fileName}.${extension}`)}"`);
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).send(buffer);
};

/* rows + columns + format -> download (recorded with its row count, see sendFile) */
export const sendTable = async (res, { rows, columns, format, fileName, title, sheetName = fileName }) => {
  res.locals.auditRead ??= {
    access: "EXPORT",
    summary: `${fileName}.${format === "xlsx" ? "xlsx" : "csv"}`,
    count: rows.length
  };
  const buffer =
    format === "xlsx" ? await toXlsx(rows, columns, { sheetName, title }) : Buffer.from(toCsv(rows, columns));
  return sendFile(res, { buffer, fileName, format: format === "xlsx" ? "xlsx" : "csv" });
};
