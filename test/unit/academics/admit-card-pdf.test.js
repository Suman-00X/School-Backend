/* Admit card PDFs (admit-cards/services/admitCardPdf.service.js, P3): two cards to an A4 page
   when their papers fit in half a page, one to a page otherwise.

     node --test test/unit/academics/admit-card-pdf.test.js
     ADMIT_CARD_PDF=/path/to/file.pdf node --test …   also writes the sample */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { isolateModules } from "./helpers/isolate.js";

const PDF = "src/modules/academics/admit-cards/services/admitCardPdf.service.js";
const load = isolateModules({
  files: { [PDF]: ["../../../../common/export/exporters.js", "../../../../common/utils/format.util.js"] }
});
const { cardHeight, drawAdmitCards } = await load(PDF);
const { renderPdf } = await import("../../../src/common/export/exporters.js");

const paper = (subjectName, examDate, extra = {}) => ({
  subjectName,
  component: null,
  displayCode: subjectName.slice(0, 3).toUpperCase(),
  examDate,
  startTime: "09:30",
  endTime: "12:30",
  room: "Hall 2",
  ...extra
});
const card = (firstName, papers) => ({
  id: firstName,
  studentId: firstName,
  issuedAt: "2026-11-02T04:30:00.000Z",
  student: { firstName, lastName: "Iyer", admissionNumber: "ADM-0042", rollNumber: "7", section: "Class 8-B" },
  exam: { examName: "Half-Yearly Examination", startDate: "2026-11-16", endDate: "2026-11-24" },
  papers
});
const SIX = ["English", "Hindi", "Mathematics", "Science", "Social Science", "Sanskrit", "Computers", "Art"].map((name, i) =>
  paper(name, `2026-11-${16 + i}`, i === 3 ? { component: "THEORY" } : {})
);
const pagesOf = buffer => buffer.toString("latin1").match(/\/Type \/Page\b/g)?.length ?? 0;
const tenant = { name: "Green Valley Public School", address: "12 Lake Road, Pune 411001", country: "IN" };

describe("admit card PDF", () => {
  it("puts two cards on a page when their papers fit, one when they don't", async () => {
    const many = Array.from({ length: 14 }, (_, i) => paper(`Paper ${i + 1}`, "2026-11-20"));
    assert.ok(cardHeight(card("A", SIX)) < cardHeight(card("B", many)));
    const two = await renderPdf(doc => drawAdmitCards(doc, { tenant, logo: null, cards: [card("Tara", SIX), card("Arjun", SIX)] }));
    assert.equal(pagesOf(two), 1);
    const three = await renderPdf(doc =>
      drawAdmitCards(doc, { tenant, logo: null, cards: [card("Tara", SIX), card("Ravi", many), card("Arjun", SIX)] })
    );
    assert.equal(pagesOf(three), 3, "the long card takes its own page");
    if (process.env.ADMIT_CARD_PDF) await writeFile(process.env.ADMIT_CARD_PDF, two);
  });
});
