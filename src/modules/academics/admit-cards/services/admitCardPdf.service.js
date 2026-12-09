import { logoBytes } from "../../../../common/export/branding.js";
import { renderPdf } from "../../../../common/export/exporters.js";
import { getTenant } from "../../../../common/tenancy/tenant.service.js";
import { dash, fullName, schoolFormatter } from "../../../../common/utils/format.util.js";

const COMPONENT_LABEL = {
  THEORY: "Theory",
  PRACTICAL: "Practical",
  INTERNAL: "Internal",
  PROJECT: "Project",
  ORAL: "Oral"
};
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* "2026-11-12" -> "Thu, 12 Nov 2026" */
const longDate = iso => {
  if (!iso) return "To be announced";
  const [y, m, d] = iso.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${d} ${MONTHS[m - 1]} ${y}`;
};

/* Paper table columns, as shares of the card's inner width */
const COLUMNS = [
  { header: "Date", share: 0.29, value: p => longDate(p.examDate) },
  /* On the school's clock (D-90): "9:30 AM–12:30 PM" or "09:30–12:30" */
  {
    header: "Time",
    share: 0.22,
    value: (p, format) => (p.startTime ? `${format.time(p.startTime)}–${format.time(p.endTime)}` : "-")
  },
  {
    header: "Subject",
    share: 0.35,
    value: p => (p.component ? `${p.subjectName} (${COMPONENT_LABEL[p.component] ?? p.component})` : p.subjectName)
  },
  { header: "Room", share: 0.14, value: p => dash(p.room) }
];

const BLUE = "#23408e";
const ROW = 15;
/* Heights of a card's parts: letterhead and title band, the student box, notes and signatures */
const HEAD = 86;
const DETAILS = 82;
const FOOT = 62;
const PAD = 14;
/* Two cards share an A4 page, a dashed cut line between them, when their papers fit (P3) */
const CUT_GAP = 24;
export const cardHeight = card => HEAD + DETAILS + ROW * (1 + Math.max(card.papers.length, 1)) + FOOT;

const exactText = (doc, text, x, y, options) => doc.text(text, x, y, { lineBreak: false, ellipsis: true, ...options });

/* One card in the box { x, y, width, height }: the school's logo and name, the student with a
   space for a photograph, the papers in the order they are written, signature lines */
const drawCard = (doc, { tenant, logo, card, format }, box) => {
  const x = box.x + PAD;
  const width = box.width - PAD * 2;
  doc.roundedRect(box.x, box.y, box.width, box.height, 6).lineWidth(1).strokeColor(BLUE).stroke();

  /* Letterhead: logo on the left, the school centred */
  let y = box.y + 12;
  if (logo) doc.image(logo, x, y, { fit: [40, 40] });
  const nameX = x + 48;
  const nameWidth = width - 96;
  doc.font("Helvetica-Bold").fontSize(14).fillColor("#000");
  exactText(doc, tenant?.name ?? "School", nameX, y + 4, { width: nameWidth, align: "center" });
  if (tenant?.address) {
    doc.font("Helvetica").fontSize(8).fillColor("#555");
    exactText(doc, tenant.address, nameX, y + 23, { width: nameWidth, align: "center" });
  }
  y += 46;
  doc.rect(x, y, width, 20).fill(BLUE);
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor("#fff");
  exactText(doc, `ADMIT CARD · ${card.exam.examName}`, x, y + 5.5, { width, align: "center" });
  y += 20 + 8;

  /* The student; a box on the right for a photograph */
  const photo = 52;
  const detailsWidth = width - photo - 10;
  const half = detailsWidth / 2;
  const dates =
    card.exam.startDate && card.exam.endDate && card.exam.startDate !== card.exam.endDate
      ? `${format.date(card.exam.startDate)} – ${format.date(card.exam.endDate)}`
      : card.exam.startDate
        ? format.date(card.exam.startDate)
        : "To be announced";
  const fields = [
    ["Student", fullName(card.student), detailsWidth],
    ["Class", dash(card.student.section), half],
    ["Roll no.", dash(card.student.rollNumber), half],
    ["Admission no.", dash(card.student.admissionNumber), half],
    ["Exam dates", dates, half]
  ];
  let fx = x;
  let fy = y;
  for (const [label, value, fieldWidth] of fields) {
    if (fx + fieldWidth > x + detailsWidth + 0.5) {
      fx = x;
      fy += 22;
    }
    doc.font("Helvetica").fontSize(7.5).fillColor("#555");
    exactText(doc, label.toUpperCase(), fx + 6, fy + 2, { width: fieldWidth - 12 });
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#000");
    exactText(doc, value, fx + 6, fy + 11, { width: fieldWidth - 12 });
    fx += fieldWidth;
  }
  doc.rect(x, y - 3, detailsWidth, 70).lineWidth(0.6).strokeColor("#c8ccd4").stroke();
  doc
    .rect(x + width - photo, y - 3, photo, 70)
    .dash(2, { space: 2 })
    .strokeColor("#999")
    .stroke()
    .undash();
  doc.font("Helvetica").fontSize(7).fillColor("#999");
  exactText(doc, "Photograph", x + width - photo, y + 28, { width: photo, align: "center" });
  y += DETAILS - 8;

  /* Papers */
  const widths = COLUMNS.map(c => c.share * width);
  const row = (values, header) => {
    if (header) doc.rect(x, y, width, ROW).fill("#eef1f8");
    let cx = x;
    doc
      .font(header ? "Helvetica-Bold" : "Helvetica")
      .fontSize(8.5)
      .fillColor("#000");
    values.forEach((value, i) => {
      exactText(doc, dash(value), cx + 4, y + 4, { width: widths[i] - 8 });
      cx += widths[i];
    });
    y += ROW;
    doc
      .moveTo(x, y)
      .lineTo(x + width, y)
      .lineWidth(0.5)
      .strokeColor("#c8ccd4")
      .stroke();
  };
  row(
    COLUMNS.map(c => c.header),
    true
  );
  if (card.papers.length) for (const paper of card.papers) row(COLUMNS.map(c => c.value(paper, format)));
  else row(["Papers to be announced", "", "", ""]);

  /* Notes and signatures, at the foot of the card */
  const foot = box.y + box.height - FOOT + 4;
  doc.font("Helvetica").fontSize(7.5).fillColor("#555");
  doc.text(
    "Bring this card to every paper and reach the hall 15 minutes early. Students without it may not be allowed in.",
    x,
    foot,
    { width }
  );
  const sign = box.y + box.height - 26;
  const line = 120;
  doc.lineWidth(0.6).strokeColor("#000");
  doc
    .moveTo(x, sign)
    .lineTo(x + line, sign)
    .stroke();
  doc
    .moveTo(x + width - line, sign)
    .lineTo(x + width, sign)
    .stroke();
  doc.font("Helvetica").fontSize(8).fillColor("#000");
  exactText(doc, "Class teacher", x, sign + 4, { width: line, align: "center" });
  exactText(doc, "Principal", x + width - line, sign + 4, { width: line, align: "center" });
  doc.fontSize(7).fillColor("#555");
  exactText(doc, `Issued ${format.date(card.issuedAt)}`, x + line, sign + 4, { width: width - line * 2, align: "center" });
  doc.fillColor("#000");
};

/* Every card, two to an A4 page when their papers fit in half a page, else one to a page */
export const drawAdmitCards = (doc, { tenant, logo, cards }) => {
  const format = schoolFormatter(tenant);
  const { left, top, right, bottom } = doc.page.margins;
  const width = doc.page.width - left - right;
  const full = doc.page.height - top - bottom;
  const half = (full - CUT_GAP) / 2;
  let slot = null; /* "top" when the top half of this page holds a card and the bottom is free */
  cards.forEach((card, i) => {
    const fits = cardHeight(card) <= half;
    if (fits && slot === "top") {
      const cut = top + half + CUT_GAP / 2;
      doc
        .moveTo(left - 20, cut)
        .lineTo(left + width + 20, cut)
        .dash(4, { space: 4 })
        .lineWidth(0.5)
        .strokeColor("#999")
        .stroke()
        .undash();
      drawCard(doc, { tenant, logo, card, format }, { x: left, y: top + half + CUT_GAP, width, height: half });
      slot = null;
      return;
    }
    if (i) doc.addPage();
    const height = fits ? half : Math.min(full, Math.max(cardHeight(card), half));
    drawCard(doc, { tenant, logo, card, format }, { x: left, y: top, width, height });
    slot = fits ? "top" : null;
  });
};

export const admitCardPdfService = {
  /* cards: one or more card views (admitCardService) -> { buffer, fileName } */
  render: async (ctx, cards, { fileName }) => {
    const tenant = await getTenant(ctx.tenantId);
    const logo = await logoBytes(tenant);
    const buffer = await renderPdf(doc => drawAdmitCards(doc, { tenant, logo, cards }));
    return { buffer, fileName };
  },

  renderOne: (ctx, card) =>
    admitCardPdfService.render(ctx, [card], {
      fileName: `admit-card-${card.student.admissionNumber ?? card.studentId}-${card.exam.examName}`
    })
};
