import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { csvQuote } from "./csv.js";
import { useUnicodeFonts } from "./fonts.js";
import { readableDates } from "../utils/format.util.js";

/* Tabular exports. `columns` = [{ key, header, width? , value?(row) }] */

const cellValue = (row, column) => {
  const value = column.value ? column.value(row) : row[column.key];
  return value === null || value === undefined ? "" : value;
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
  const sheet = workbook.addWorksheet(sheetName.slice(0, 31));
  if (title) {
    /* The title reads like the app ("as of 9 Dec 2026"); cells keep their machine values */
    sheet.addRow([readableDates(title)]).font = { bold: true, size: 14 };
    sheet.addRow([]);
  }
  const header = sheet.addRow(columns.map(c => c.header));
  header.font = { bold: true };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF7" } };
  header.alignment = { wrapText: true, vertical: "top" };
  for (const row of rows) sheet.addRow(columns.map(c => cellValue(row, c)));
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
export const sendTable = async (res, { rows, columns, format, fileName, title }) => {
  res.locals.auditRead ??= {
    access: "EXPORT",
    summary: `${fileName}.${format === "xlsx" ? "xlsx" : "csv"}`,
    count: rows.length
  };
  const buffer =
    format === "xlsx" ? await toXlsx(rows, columns, { sheetName: fileName, title }) : Buffer.from(toCsv(rows, columns));
  return sendFile(res, { buffer, fileName, format: format === "xlsx" ? "xlsx" : "csv" });
};
