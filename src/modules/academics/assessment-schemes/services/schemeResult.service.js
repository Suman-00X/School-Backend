import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { enrollmentService } from "../../enrollments/index.js";
import { policyView } from "../../result-policies/index.js";
import { reportCardPdfService, resultPreviewService, resultPublicationService } from "../../report-cards/index.js";
import { sectionService } from "../../sections/index.js";
import { teachingScope } from "../../teacher-assignments/index.js";
import { assessmentSchemeService } from "./assessmentScheme.service.js";
import { allSheets, schemeReport } from "./schemeSheets.service.js";

/* Results of an assessment scheme: live sheets and report cards, preview and versioned
   publication. The weighting rules are in schemeWeighting.service.js and the sheets are built
   in schemeSheets.service.js */
export { schemeReport } from "./schemeSheets.service.js";

const lockScheme = async (ctx, schemeId, tx) => {
  const row = await assessmentSchemeService.lockForUpdate(ctx, schemeId, { dbc: tx });
  if (!row) throw notFound("Assessment scheme");
  return row;
};

const computeFor = ctx => async row => {
  const scheme = await assessmentSchemeService.getById(ctx, row.id);
  return {
    sheets: await allSheets(ctx, scheme),
    sourceName: scheme.name,
    academicYearId: scheme.academicYearId,
    reportFor: schemeReport
  };
};

export const schemeResultService = {
  /* A section's weighted result sheet */
  forSection: async (ctx, schemeId, sectionId) => {
    const scheme = await assessmentSchemeService.getById(ctx, schemeId);
    const section = await sectionService.findById(ctx, sectionId);
    if (!section) throw notFound("Section");
    await teachingScope.assertReportCards(ctx, sectionId);
    if (section.academicYearId !== scheme.academicYearId) {
      throw unprocessable("The scheme and the section are in different academic years");
    }
    const sheets = await allSheets(ctx, scheme, undefined, { classId: section.classId });
    const sheet = sheets.find(s => s.section.id === sectionId);
    if (!sheet) throw unprocessable(`The section sits none of the exams in ${scheme.name}`);
    return sheet;
  },

  /* One student's live weighted report card */
  forStudent: async (ctx, schemeId, studentId) => {
    const scheme = await assessmentSchemeService.getById(ctx, schemeId);
    const enrollment = await enrollmentService.findForStudent(ctx, studentId, scheme.academicYearId);
    if (!enrollment) throw notFound("Enrollment for this student in the academic year");
    await teachingScope.assertReportCards(ctx, enrollment.sectionId);
    const section = await sectionService.findById(ctx, enrollment.sectionId);
    const sheet = (await allSheets(ctx, scheme, undefined, { classId: section?.classId })).find(
      s => s.section.id === enrollment.sectionId
    );
    const row = sheet?.students.find(s => s.studentId === studentId);
    if (!row) throw notFound(`${scheme.name} results for this student`);
    return {
      student: {
        id: studentId,
        rollNumber: enrollment.rollNumber,
        section: { id: sheet.section.id, name: sheet.section.name }
      },
      academicYearId: scheme.academicYearId,
      report: schemeReport(sheet, row),
      row
    };
  },

  pdf: async (ctx, schemeId, studentId) => {
    const { student, report, row, academicYearId } = await schemeResultService.forStudent(ctx, schemeId, studentId);
    return reportCardPdfService.renderReport(ctx, {
      report,
      student: { ...student, firstName: row.firstName, lastName: row.lastName, admissionNumber: row.admissionNumber },
      academicYearId,
      footnote: report.scheme.resultsPublishedAt ? "Live results" : "Provisional: these results are not published yet"
    });
  },

  /* A policy on the scheme's real marks; nothing is saved */
  preview: async (ctx, schemeId, { sectionId, policyId, policy }) => {
    const scheme = await assessmentSchemeService.getById(ctx, schemeId);
    const config = await resultPreviewService.policyFrom(ctx, { policyId, policy });
    const [previewSheets, currentSheets] = await Promise.all([
      allSheets(ctx, scheme, { policy: config, source: "PREVIEW" }),
      allSheets(ctx, scheme)
    ]);
    return {
      scheme: { id: scheme.id, name: scheme.name },
      policy: policyView(config),
      ...resultPreviewService.compare(previewSheets, currentSheets, sectionId)
    };
  },

  publish: async (ctx, schemeId, { allowIncomplete = false } = {}) =>
    resultPublicationService.publishVersion(ctx, {
      kind: "SCHEME",
      sourceId: schemeId,
      allowIncomplete,
      lock: async tx => {
        const row = await lockScheme(ctx, schemeId, tx);
        if (row.resultsPublishedAt) {
          throw conflict(`Results for ${row.name} are already published. To publish changes, add a new version.`);
        }
        return row;
      },
      compute: computeFor(ctx),
      after: (tx, row, publishedAt) =>
        assessmentSchemeService.setResultsPublishedAt(ctx, row.id, publishedAt, { dbc: tx })
    }),

  revise: (ctx, schemeId, { allowIncomplete = false } = {}) =>
    resultPublicationService.publishVersion(ctx, {
      kind: "SCHEME",
      sourceId: schemeId,
      allowIncomplete,
      lock: async tx => {
        const row = await lockScheme(ctx, schemeId, tx);
        if (!row.resultsPublishedAt) throw conflict(`Results for ${row.name} are not published. Publish them first.`);
        return row;
      },
      compute: computeFor(ctx),
      after: async (tx, row) => row
    }),

  withdraw: (ctx, schemeId) =>
    resultPublicationService.withdrawVersion(ctx, {
      kind: "SCHEME",
      sourceId: schemeId,
      lock: async tx => {
        const row = await lockScheme(ctx, schemeId, tx);
        if (!row.resultsPublishedAt) throw notFound("Result publication");
        return row;
      },
      after: (tx, row) => assessmentSchemeService.setResultsPublishedAt(ctx, row.id, null, { dbc: tx })
    }),

  versions: async (ctx, schemeId, query) => {
    await assessmentSchemeService.getById(ctx, schemeId);
    return resultPublicationService.versions(ctx, "SCHEME", schemeId, query);
  },

  integrity: async (ctx, schemeId, version) => {
    await assessmentSchemeService.getById(ctx, schemeId);
    return resultPublicationService.integrity(ctx, "SCHEME", schemeId, version);
  },

  compare: async (ctx, schemeId, { sectionId, version }) => {
    const scheme = await assessmentSchemeService.getById(ctx, schemeId);
    if (sectionId) await teachingScope.assertReportCards(ctx, sectionId);
    return resultPublicationService.compareWith(ctx, {
      kind: "SCHEME",
      sourceId: schemeId,
      sourceName: scheme.name,
      version,
      sectionId,
      liveSheets: await allSheets(ctx, scheme),
      reportFor: schemeReport
    });
  }
};
