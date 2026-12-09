/* Spreadsheet exports (P6): codes written as words, ISO dates as real date cells in XLSX,
   and sheet names shortened at a word instead of cut at 31 characters.

     node --test test/unit/common/exports-xlsx.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import { codeLabel, sheetNameOf, toCsv, toXlsx } from "../../../src/common/export/exporters.js";

const columns = [
  { key: "name", header: "Name" },
  { key: "role", header: "Role", labels: { STAFF: "Office staff" } },
  { key: "direction", header: "Direction", labels: true },
  { key: "on", header: "On" },
  { key: "code", header: "Code", type: "text" }
];
const rows = [
  { name: "Asha", role: "STAFF", direction: "PICKUP_ONLY", on: "2026-12-09", code: "2026-01-02" },
  { name: "Ravi", role: "STUDENT", direction: null, on: "", code: "X" }
];

describe("codeLabel", () => {
  it("uses the map, else sentence case for a code, and leaves other text alone", () => {
    assert.equal(codeLabel("BANK_TRANSFER"), "Bank transfer");
    assert.equal(codeLabel("UPI", { UPI: "UPI" }), "UPI");
    assert.equal(codeLabel("Rahul Kumar"), "Rahul Kumar");
    assert.equal(codeLabel(12), 12);
  });
});

describe("sheetNameOf", () => {
  it("drops the file name's dates and cuts at a word, within 31 characters", () => {
    assert.equal(sheetNameOf("fee-collections-2026-04-01-to-2026-12-09"), "Fee collections");
    assert.equal(sheetNameOf("low-stock-2026-12-09"), "Low stock");
    assert.equal(sheetNameOf("students-2026-27"), "Students 2026-27");
    assert.equal(sheetNameOf("Class 10-A Half Yearly Examination 2026"), "Class 10-A Half Yearly");
    assert.equal(sheetNameOf("a/b:c*[d]?"), "A b c d");
    assert.equal(sheetNameOf(""), "Sheet1");
    for (const name of ["x".repeat(40), "word ".repeat(10)]) assert.ok(sheetNameOf(name).length <= 31);
  });
});

describe("toCsv and toXlsx", () => {
  it("write codes as words in both; CSV keeps ISO dates", () => {
    const [, first, second] = toCsv(rows, columns).trim().split("\r\n");
    assert.equal(first, "Asha,Office staff,Pickup only,2026-12-09,2026-01-02");
    assert.equal(second, "Ravi,Student,,,X");
  });

  it("writes an ISO date as a date cell, unless the column is text", async () => {
    const buffer = await toXlsx(rows, columns, { sheetName: "report-2026-12-09", title: "Report" });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const [sheet] = workbook.worksheets;
    assert.equal(sheet.name, "Report");
    const row = sheet.getRow(4);
    assert.equal(row.getCell(2).value, "Office staff");
    assert.ok(row.getCell(4).value instanceof Date);
    assert.equal(row.getCell(4).value.toISOString(), "2026-12-09T00:00:00.000Z");
    assert.equal(row.getCell(4).numFmt, "dd mmm yyyy");
    assert.equal(row.getCell(5).value, "2026-01-02");
  });
});
