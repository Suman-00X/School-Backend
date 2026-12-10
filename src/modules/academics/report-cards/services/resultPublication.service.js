import { createHash } from "node:crypto";
import { plainJson, seal, sealMatches } from "../../../../common/crypto/integrity.js";
import { claimOnce, isClaimed, releaseClaim } from "../../../../common/jobs/claims.js";
import { eq } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { AppError, conflict, ERROR_CODES, notFound } from "../../../../common/http/errors.js";
import { EXAM_RESULTS_PUBLISHED, EXAM_RESULTS_REVISED, examService } from "../../exams/index.js";
import { teachingScope } from "../../teacher-assignments/index.js";
import { resultPublications } from "../models/resultPublication.schema.js";
import { reportSnapshotRepository } from "../repositories/reportSnapshot.repository.js";
import { resultPublicationRepository } from "../repositories/resultPublication.repository.js";
import { reportCardService, studentReport } from "./reportCard.service.js";
import { diffReports, SECTION_FIELDS } from "./resultDiff.service.js";

/* Publishing results freezes every student's report card as an immutable snapshot
   (MongoDB report_snapshots), one set per version (result_publications).

   publish:  lock the exam/scheme row -> compute every sheet -> version N+1 -> snapshots -> visible
   revise:   the same while already published; version N is superseded
   withdraw: hides the current version from the portal; snapshots are kept
   Snapshots are sealed (HMAC) and their seals listed on the publication, so a snapshot changed,
   added or removed directly in MongoDB is detected (sealed(), verifyPublication()). */

const hashOf = report => createHash("sha256").update(JSON.stringify(report)).digest("hex");

/* Every stored field except the seal itself */
const SNAPSHOT_SEAL = "report-snapshot-seal";
const SEALED_FIELDS = [
  "tenantId",
  "publicationId",
  "kind",
  "sourceId",
  "sourceName",
  "version",
  "academicYearId",
  "sectionId",
  "classId",
  "studentId",
  "student",
  "policy",
  "report",
  "contentHash",
  "publishedAt",
  "publishedBy"
];
const sealedContent = snapshot => Object.fromEntries(SEALED_FIELDS.map(field => [field, snapshot[field] ?? null]));

const statusOf = publication =>
  publication.withdrawnAt ? "WITHDRAWN" : publication.supersededAt ? "SUPERSEDED" : "CURRENT";

export const publicationView = publication => publication && { ...publication, status: statusOf(publication) };

/* The once-only claim of telling families about a corrected version (U24) */
const revisionNoticeKey = (tenantId, examId, version) => `results-revised:${tenantId}:${examId}:${version}`;

const sourceKey = kind => (kind === "EXAM" ? "examId" : "schemeId");

/* Snapshot documents for every student of every sheet */
const snapshotDocs = (sheets, { kind, sourceId, sourceName, academicYearId, reportFor }) =>
  sheets.flatMap(sheet =>
    sheet.students.map(row => {
      const { resultsPublishedAt: _published, ...source } = (kind === "EXAM" ? sheet.exam : sheet.scheme) ?? {};
      const report = { ...reportFor(sheet, row), [kind === "EXAM" ? "exam" : "scheme"]: source };
      return {
        kind,
        sourceId,
        sourceName,
        academicYearId,
        sectionId: sheet.section.id,
        classId: sheet.section.classId,
        studentId: row.studentId,
        student: {
          id: row.studentId,
          firstName: row.firstName,
          lastName: row.lastName,
          admissionNumber: row.admissionNumber ?? null,
          studentCode: row.studentCode ?? null,
          rollNumber: row.rollNumber,
          enrollmentStatus: row.enrollmentStatus,
          section: { id: sheet.section.id, name: sheet.section.name }
        },
        policy: sheet.policy,
        report,
        contentHash: hashOf(report)
      };
    })
  );

/* Report cards still waiting for marks, section by section: a student with no mark at all, or
   with some pending (INCOMPLETE). -> [{ sectionId, sectionName, students, incomplete, noMarks }] */
export const incompleteBySection = sheets =>
  sheets
    .map(sheet => {
      const incomplete = sheet.students.filter(row => row.result === "INCOMPLETE");
      const noMarks = incomplete.filter(row =>
        row.subjects?.length ? row.subjects.every(line => line.status === "NOT_RECORDED") : false
      ).length;
      return {
        sectionId: sheet.section.id,
        sectionName: sheet.section.name,
        students: sheet.students.length,
        incomplete: incomplete.length,
        noMarks
      };
    })
    .filter(section => section.incomplete > 0);

/* Families are told once, so publishing results with marks missing must be a choice (B7):
   refused with RESULTS_INCOMPLETE, the sections in `details`, unless allowIncomplete */
const assertComplete = (sheets, sourceName) => {
  const sections = incompleteBySection(sheets);
  if (!sections.length) return;
  const total = sections.reduce((n, s) => n + s.incomplete, 0);
  const of = sheets.reduce((n, sheet) => n + sheet.students.length, 0);
  const parts = sections.map(s =>
    s.noMarks === s.students
      ? `${s.sectionName}: no marks entered`
      : `${s.sectionName}: ${s.incomplete} of ${s.students} with marks pending`
  );
  throw new AppError(
    409,
    ERROR_CODES.RESULTS_INCOMPLETE,
    `${total} of ${of} report cards of ${sourceName} are incomplete (${parts.join("; ")}). Enter the missing marks, or publish anyway.`,
    sections.map(s => ({ field: "sectionId", message: parts[sections.indexOf(s)], ...s }))
  );
};

/* Generic publish/revise of an exam or scheme.
   lock(tx) -> locked source row (throws 404/409); compute(source) -> { sheets, sourceName, academicYearId, reportFor };
   after(tx, source, publishedAt) -> updated source row.
   Snapshots are inserted before the PostgreSQL commit, under the new publication's id. If the
   commit fails they stay behind as orphans: nothing reads them (every read starts from a
   committed publication) and they never block a later attempt, so nothing is ever deleted. */
const publishVersion = async (ctx, { kind, sourceId, lock, compute, after, allowIncomplete = false }) =>
  transaction(async tx => {
    const source = await lock(tx);
    const { sheets, sourceName, academicYearId, reportFor } = await compute(source);
    if (!allowIncomplete) assertComplete(sheets, sourceName);
    const docs = snapshotDocs(sheets, { kind, sourceId, sourceName, academicYearId, reportFor });

    const version = (await resultPublicationRepository.latestVersion(ctx.tenantId, kind, sourceId, { dbc: tx })) + 1;
    const previous =
      version > 1 &&
      (await resultPublicationRepository.findOne(
        ctx.tenantId,
        [resultPublicationRepository.sourceCondition(kind, sourceId), eq(resultPublications.version, version - 1)],
        { dbc: tx }
      ));
    const previousHashes = previous ? await reportSnapshotRepository.hashesOf(ctx.tenantId, previous.id) : null;
    const changedCount = previousHashes
      ? docs.filter(doc => previousHashes.get(doc.studentId) !== doc.contentHash).length +
        [...previousHashes.keys()].filter(id => !docs.some(doc => doc.studentId === id)).length
      : null;

    const publishedAt = new Date();
    const current = await resultPublicationRepository.findCurrent(ctx.tenantId, kind, sourceId, { dbc: tx });
    if (current) {
      await resultPublicationRepository.update(ctx.tenantId, current.id, { supersededAt: publishedAt }, { dbc: tx });
    }
    const publication = await resultPublicationRepository.create(
      ctx.tenantId,
      {
        kind,
        [sourceKey(kind)]: sourceId,
        academicYearId,
        version,
        publishedAt,
        publishedBy: ctx.userId ?? null,
        reportCount: docs.length,
        changedCount
      },
      { dbc: tx }
    );

    /* Seal each snapshot and record every seal on the publication (the manifest) */
    const stored = docs.map(doc =>
      plainJson({
        ...doc,
        tenantId: ctx.tenantId,
        publicationId: publication.id,
        version,
        publishedAt,
        publishedBy: ctx.userId ?? null
      })
    );
    const sealedDocs = stored.map(doc => ({ ...doc, seal: seal(SNAPSHOT_SEAL, sealedContent(doc)) }));
    await resultPublicationRepository.setManifest(
      ctx.tenantId,
      publication.id,
      Object.fromEntries(sealedDocs.map(doc => [doc.studentId, doc.seal])),
      { dbc: tx }
    );
    await reportSnapshotRepository.insertMany(ctx.tenantId, sealedDocs);
    const updated = await after(tx, source, publishedAt);
    return { source: updated, publication: publicationView(publication) };
  });

/* Generic withdrawal: hide the current version (in PostgreSQL); its snapshots are untouched */
const withdrawVersion = async (ctx, { kind, sourceId, lock, after }) =>
  transaction(async tx => {
    const source = await lock(tx);
    const withdrawnAt = new Date();
    const current = await resultPublicationRepository.findCurrent(ctx.tenantId, kind, sourceId, { dbc: tx });
    if (current) {
      await resultPublicationRepository.update(
        ctx.tenantId,
        current.id,
        { withdrawnAt, withdrawnBy: ctx.userId ?? null },
        { dbc: tx }
      );
    }
    const updated = await after(tx, source);
    return { source: updated, publication: current ? publicationView({ ...current, withdrawnAt }) : null };
  });

/* Integrity of one snapshot against its seal and its publication's manifest */
export const sealed = (snapshot, manifest) =>
  Boolean(manifest) &&
  manifest[snapshot.studentId] === snapshot.seal &&
  sealMatches(SNAPSHOT_SEAL, sealedContent(snapshot), snapshot.seal);

/* Check every snapshot of one published version: edited, forged or missing ones */
export const verifyPublication = async (ctx, publication) => {
  const manifest = (await resultPublicationRepository.manifestOf(ctx.tenantId, publication.id)) ?? {};
  const snapshots = await reportSnapshotRepository.findMany(ctx.tenantId, { publicationId: publication.id });
  const seen = new Set();
  const tampered = [];
  const unexpected = [];
  for (const snapshot of snapshots) {
    seen.add(snapshot.studentId);
    if (!(snapshot.studentId in manifest)) unexpected.push(snapshot.studentId);
    else if (!sealed(snapshot, manifest)) tampered.push(snapshot.studentId);
  }
  const missing = Object.keys(manifest).filter(studentId => !seen.has(studentId));
  return {
    publicationId: publication.id,
    version: publication.version,
    expected: Object.keys(manifest).length,
    verified: snapshots.length - tampered.length - unexpected.length,
    intact: !tampered.length && !missing.length && !unexpected.length,
    tampered,
    missing,
    unexpected
  };
};

/* Students whose own report card differs between a version and the one before it (U24): their
   figures, rank or subjects, not only a section-wide figure; students new in the version count
   too, students who left do not. -> [studentId] */
export const changedStudents = async (ctx, kind, sourceId, publication) => {
  if (publication.version < 2) return [];
  const previous = await resultPublicationRepository.findOne(ctx.tenantId, [
    resultPublicationRepository.sourceCondition(kind, sourceId),
    eq(resultPublications.version, publication.version - 1)
  ]);
  if (!previous) return [];
  const [now, before] = await Promise.all([
    reportSnapshotRepository.findMany(ctx.tenantId, { publicationId: publication.id }),
    reportSnapshotRepository.findMany(ctx.tenantId, { publicationId: previous.id })
  ]);
  const earlier = new Map(before.map(snapshot => [snapshot.studentId, snapshot.report]));
  return now
    .filter(snapshot => snapshot.student?.enrollmentStatus !== "LEFT")
    .filter(
      snapshot =>
        !earlier.has(snapshot.studentId) ||
        diffReports(earlier.get(snapshot.studentId), snapshot.report).some(change => !SECTION_FIELDS.has(change.field))
    )
    .map(snapshot => snapshot.studentId);
};

const versionOrCurrent = async (ctx, kind, sourceId, version, sourceName) => {
  const publication = version
    ? await resultPublicationRepository.findOne(ctx.tenantId, [
        resultPublicationRepository.sourceCondition(kind, sourceId),
        eq(resultPublications.version, version)
      ])
    : ((await resultPublicationRepository.findCurrent(ctx.tenantId, kind, sourceId)) ??
      (
        await resultPublicationRepository.list(ctx.tenantId, {
          limit: 1,
          conditions: [resultPublicationRepository.sourceCondition(kind, sourceId)]
        })
      ).rows[0]);
  if (!publication)
    throw notFound(version ? `Version ${version} of ${sourceName}'s results` : `Published results of ${sourceName}`);
  return publication;
};

/* Live results vs a published version, student by student. liveSheets are this source's sheets now. */
const compareWith = async (ctx, { kind, sourceId, sourceName, version, sectionId, liveSheets, reportFor }) => {
  const publication = await versionOrCurrent(ctx, kind, sourceId, version, sourceName);
  const visible = await teachingScope.classTeacherSectionIds(ctx);
  const inScope = id => (!sectionId || id === sectionId) && (!visible || visible.includes(id));

  const snapshots = (await reportSnapshotRepository.findMany(ctx.tenantId, { publicationId: publication.id })).filter(
    snapshot => inScope(snapshot.sectionId)
  );
  const published = new Map(snapshots.map(snapshot => [snapshot.studentId, snapshot]));
  const live = new Map(
    liveSheets
      .filter(sheet => inScope(sheet.section.id))
      .flatMap(sheet => sheet.students.map(row => [row.studentId, { sheet, row, report: reportFor(sheet, row) }]))
  );

  const students = [];
  for (const studentId of new Set([...published.keys(), ...live.keys()])) {
    const snapshot = published.get(studentId);
    const now = live.get(studentId);
    const changes = snapshot && now ? diffReports(snapshot.report, now.report) : [];
    students.push({
      studentId,
      firstName: now?.row.firstName ?? snapshot?.student.firstName,
      lastName: now?.row.lastName ?? snapshot?.student.lastName,
      section: now?.sheet.section.name ?? snapshot?.student.section.name,
      status: !snapshot ? "NOT_PUBLISHED" : !now ? "NO_LONGER_LISTED" : changes.length ? "CHANGED" : "UNCHANGED",
      changes
    });
  }
  students.sort((a, b) => `${a.section}${a.lastName}`.localeCompare(`${b.section}${b.lastName}`));
  const count = status => students.filter(s => s.status === status).length;
  return {
    publication: publicationView(publication),
    summary: {
      students: students.length,
      unchanged: count("UNCHANGED"),
      changed: count("CHANGED"),
      notPublished: count("NOT_PUBLISHED"),
      noLongerListed: count("NO_LONGER_LISTED")
    },
    students
  };
};

const lockExam = (ctx, examId, tx) =>
  examService.lockForUpdate(ctx, examId, { dbc: tx }).then(exam => {
    if (!exam) throw notFound("Exam");
    return exam;
  });

const computeExam = ctx => async exam => ({
  sheets: await reportCardService.forExam(ctx, exam),
  sourceName: exam.examName,
  academicYearId: exam.academicYearId,
  reportFor: studentReport
});

export const resultPublicationService = {
  /* Exams: POST /exams/:examId/result-publication */
  publishExam: async (ctx, examId, { allowIncomplete = false } = {}) => {
    const result = await publishVersion(ctx, {
      kind: "EXAM",
      sourceId: examId,
      allowIncomplete,
      lock: async tx => {
        const exam = await lockExam(ctx, examId, tx);
        if (exam.resultsPublishedAt) {
          throw conflict(`Results for ${exam.examName} are already published. To publish changes, add a new version.`);
        }
        return exam;
      },
      compute: computeExam(ctx),
      after: (tx, exam, publishedAt) => examService.setResultsPublishedAt(ctx, exam.id, publishedAt, { dbc: tx })
    });
    await publish(EXAM_RESULTS_PUBLISHED, {
      tenantId: ctx.tenantId,
      examId,
      academicYearId: result.source.academicYearId
    });
    return result;
  },

  /* POST /exams/:examId/result-publication/versions: re-publish while published. Families are
     not told; affectedStudents is how many could be (notifyExamRevision) */
  reviseExam: async (ctx, examId, { allowIncomplete = false } = {}) => {
    const result = await publishVersion(ctx, {
      kind: "EXAM",
      sourceId: examId,
      allowIncomplete,
      lock: async tx => {
        const exam = await lockExam(ctx, examId, tx);
        if (!exam.resultsPublishedAt) {
          throw conflict(`Results for ${exam.examName} are not published. Publish them first.`);
        }
        return exam;
      },
      compute: computeExam(ctx),
      after: async (tx, exam) => exam
    });
    const affected = await changedStudents(ctx, "EXAM", examId, result.publication);
    return { ...result, affectedStudents: affected.length };
  },

  /* POST /exams/:examId/result-publication/versions/:version/notifications: tell the families of
     the students whose report card changed in this version (the one on the portal), once */
  notifyExamRevision: async (ctx, examId, version) => {
    const exam = await reportCardService.loadExam(ctx, examId);
    const publication = await resultPublicationRepository.findOne(ctx.tenantId, [
      resultPublicationRepository.sourceCondition("EXAM", examId),
      eq(resultPublications.version, version)
    ]);
    if (!publication) throw notFound(`Published version ${version}`);
    if (statusOf(publication) !== "CURRENT")
      throw conflict(`Version ${version} is not on the portal: only the version families see can be sent to them`);
    if (version === 1) throw conflict(`Families were told when ${exam.examName} results were first published`);
    const studentIds = await changedStudents(ctx, "EXAM", examId, publication);
    if (!studentIds.length) return { exam, version, students: 0 };
    const claim = revisionNoticeKey(ctx.tenantId, examId, version);
    if (!(await claimOnce(claim))) throw conflict(`Families were already told about version ${version}`);
    try {
      await publish(EXAM_RESULTS_REVISED, { tenantId: ctx.tenantId, examId, version, studentIds });
    } catch (error) {
      await releaseClaim(claim);
      throw error;
    }
    return { exam, version, students: studentIds.length };
  },

  withdrawExam: (ctx, examId) =>
    withdrawVersion(ctx, {
      kind: "EXAM",
      sourceId: examId,
      lock: async tx => {
        const exam = await lockExam(ctx, examId, tx);
        if (!exam.resultsPublishedAt) throw notFound("Result publication");
        return exam;
      },
      after: (tx, exam) => examService.setResultsPublishedAt(ctx, exam.id, null, { dbc: tx })
    }),

  versions: async (ctx, kind, sourceId, { page, limit }) => {
    const result = await resultPublicationRepository.list(ctx.tenantId, {
      page,
      limit,
      conditions: [resultPublicationRepository.sourceCondition(kind, sourceId)],
      with: { publisher: { columns: { id: true, firstName: true, lastName: true } } }
    });
    return { ...result, rows: result.rows.map(publicationView) };
  },

  /* Check that every snapshot of one published version is exactly as published */
  integrity: async (ctx, kind, sourceId, version) => {
    const publication = await resultPublicationRepository.findOne(ctx.tenantId, [
      resultPublicationRepository.sourceCondition(kind, sourceId),
      eq(resultPublications.version, version)
    ]);
    if (!publication) throw notFound(`Published version ${version}`);
    return verifyPublication(ctx, publication);
  },

  examIntegrity: async (ctx, examId, version) => {
    await reportCardService.loadExam(ctx, examId);
    return resultPublicationService.integrity(ctx, "EXAM", examId, version);
  },

  /* familiesNotified: the families were told about this corrected version (U24), so it can't be
     sent again */
  examVersions: async (ctx, examId, query) => {
    await reportCardService.loadExam(ctx, examId);
    const result = await resultPublicationService.versions(ctx, "EXAM", examId, query);
    const rows = await Promise.all(
      result.rows.map(async row => ({
        ...row,
        familiesNotified: row.version > 1 && (await isClaimed(revisionNoticeKey(ctx.tenantId, examId, row.version)))
      }))
    );
    return { ...result, rows };
  },

  compareExam: async (ctx, examId, { sectionId, version }) => {
    const exam = await reportCardService.loadExam(ctx, examId);
    if (sectionId) await teachingScope.assertReportCards(ctx, sectionId);
    return compareWith(ctx, {
      kind: "EXAM",
      sourceId: examId,
      sourceName: exam.examName,
      version,
      sectionId,
      liveSheets: await reportCardService.forExam(ctx, exam),
      reportFor: studentReport
    });
  },

  /* For assessment schemes (same mechanics, their own sheets) */
  publishVersion,
  withdrawVersion,
  compareWith
};
