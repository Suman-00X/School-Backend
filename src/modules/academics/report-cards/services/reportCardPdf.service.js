import { createHash } from "node:crypto";
import { htmlToPdf } from "../../../../common/export/htmlPdf.js";
import { notFound } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { counter } from "../../../../common/observability/metrics.js";
import { storage } from "../../../../common/storage/storage.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { studentService } from "../../../users/students/index.js";
import { certificateFormatService, certificateRenderService } from "../../certificates/index.js";
import { reportCardService } from "./reportCard.service.js";
import { buildReportCardValues } from "./reportCardFormat.service.js";

/* Report cards print from the school's REPORT_CARD format (HTML + CSS, edited with the
   certificate formats) through headless Chrome, like certificates. A published card
   prints with the format version that was in use when it was published. */

const nameOf = report => (report.kind === "SCHEME" ? report.scheme?.name : report.exam?.examName);

/* Printed PDFs of published snapshots are kept in the file storage (AUD-083), one per snapshot
   version, named by a hash of the filled HTML: the same document is printed once, and a change
   in anything it shows (the issue date, the school's name or logo) prints a new one, which
   replaces the old file. Storage that fails only means printing again. */
const cacheUses = counter("report_card_pdf_cache_total", "Published report-card PDFs: from storage or printed", [
  "outcome"
]);
for (const outcome of ["hit", "miss"]) cacheUses.inc({ outcome }, 0);

const cachedPdf = async (ctx, snapshot, html) => {
  const folder = `${ctx.tenantId}/report-card-pdfs/${snapshot.id}-v${snapshot.version}/`;
  const key = `${folder}${createHash("sha256").update(html).digest("hex")}.pdf`;
  try {
    const stored = Buffer.concat(await (await storage.getStream(key)).toArray());
    cacheUses.inc({ outcome: "hit" });
    return stored;
  } catch {
    /* Not printed yet */
  }
  const pdf = await htmlToPdf(html);
  cacheUses.inc({ outcome: "miss" });
  try {
    for (const { key: old } of await storage.list(folder)) if (old !== key) await storage.remove(old);
    await storage.put(key, pdf, { contentType: "application/pdf" });
  } catch (error) {
    logger.warn({ err: error, tenantId: ctx.tenantId, snapshotId: snapshot.id }, "Report card PDF not kept in storage");
  }
  return pdf;
};

/* A printable report card. Shows what the policy shows students and parents (ranks hidden when it says so). */
export const reportCardPdfService = {
  /* report: a report body; student: { firstName, middleName?, lastName, admissionNumber, rollNumber, section };
     publishedAt: a published card's moment (picks the format version of then);
     snapshot: { id, version } of a published card (its PDF is kept, see cachedPdf) */
  renderReport: async (ctx, { report, student, academicYearId, footnote, publishedAt, snapshot }) => {
    const [format, values] = await Promise.all([
      publishedAt
        ? certificateFormatService.inUseAt(ctx, "REPORT_CARD", publishedAt)
        : certificateFormatService.current(ctx, "REPORT_CARD"),
      buildReportCardValues(ctx, { report, student, academicYearId, footnote })
    ]);
    const name = nameOf(report);
    const html = await certificateRenderService.document(ctx, format, values, { title: `Report card: ${name}` });
    const buffer = snapshot ? await cachedPdf(ctx, snapshot, html) : await htmlToPdf(html);
    return { buffer, fileName: `report-card-${student?.admissionNumber ?? student?.id}-${name}` };
  },

  /* Live report card of one exam (staff): marked provisional when not yet published */
  render: async (ctx, studentId, { examId }) => {
    const card = await reportCardService.forStudent(ctx, studentId, { examId });
    const report = card.reports[0];
    if (!report) throw notFound("Report card");
    const [person] = await studentService.findManyByIds(ctx, [studentId], { withMiddleName: true });
    return reportCardPdfService.renderReport(ctx, {
      report,
      student: {
        id: studentId,
        firstName: person?.user?.firstName,
        middleName: person?.user?.middleName,
        lastName: person?.user?.lastName,
        admissionNumber: person?.admissionNumber,
        rollNumber: card.student.rollNumber,
        section: card.student.section
      },
      academicYearId: card.academicYearId,
      footnote: report.exam.resultsPublishedAt ? "Live results" : "Provisional: these results are not published yet"
    });
  },

  /* A published snapshot, exactly as it was published (dated in the school's time zone). Snapshots
     keep the first and last name only, so the middle name is today's (AUD-138). */
  renderSnapshot: async (ctx, snapshot) =>
    reportCardPdfService.renderReport(ctx, {
      report: snapshot.report,
      student: {
        ...snapshot.student,
        middleName:
          snapshot.student?.middleName ??
          (
            await studentService.findManyByIds(ctx, [snapshot.studentId ?? snapshot.student?.id].filter(Boolean), {
              withMiddleName: true
            })
          )[0]?.user?.middleName
      },
      academicYearId: snapshot.academicYearId,
      publishedAt: snapshot.publishedAt,
      snapshot,
      footnote: `Published ${(await schoolFormat(ctx.tenantId)).date(snapshot.publishedAt)} (version ${snapshot.version})`
    })
};
