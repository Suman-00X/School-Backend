/* Data migration 0004 (P4, U18): a school still using the old standard report card (its
   latest REPORT_CARD version is, character for character, the standard it was given) gets
   today's standard as its next version: the result tile first, ranks out of the students
   ranked. A school that changed its format keeps it (the editor offers the new standard). */
import { and, eq } from "drizzle-orm";
import { certificateFormatVersions as versions } from "../../src/modules/academics/certificates/models/certificate.schema.js";
import { certificateFormatRepository } from "../../src/modules/academics/certificates/repositories/certificateFormat.repository.js";
import { certificateFormatService } from "../../src/modules/academics/certificates/index.js";
import { reportCardFormat } from "../../src/modules/academics/report-cards/index.js";
import { REPORT_CARD_STANDARD_V1 } from "./reportCardStandardV1.js";

const TYPE = "REPORT_CARD";
export const UPDATE_NOTE = "The standard format, updated: the result first, ranks out of the students ranked (U18, P4)";

const same = (version, format) => version.html === format.html && (version.css ?? "") === format.css;

/* -> { state, version }: state NONE (no version yet: the school gets today's standard when
   the formats are first opened), CURRENT (already today's standard), CUSTOM (changed by the
   school: left as it is), UPDATED (or, on a dry run, WOULD_UPDATE) */
export const refreshReportCardStandard = async (tenantId, { dryRun = false } = {}) => {
  const latest = await certificateFormatRepository.latestNumber(tenantId, TYPE);
  if (!latest) return { state: "NONE", version: 0 };
  const current = await certificateFormatRepository.findOne(tenantId, [
    and(eq(versions.type, TYPE), eq(versions.version, latest))
  ]);
  const standard = reportCardFormat.defaultFormat();
  if (same(current, standard)) return { state: "CURRENT", version: latest };
  if (!same(current, REPORT_CARD_STANDARD_V1)) return { state: "CUSTOM", version: latest };
  if (dryRun) return { state: "WOULD_UPDATE", version: latest };
  /* As a save from the editor opened at that version: 409 if someone saved meanwhile */
  const saved = await certificateFormatService.save({ tenantId, userId: null }, TYPE, {
    name: current.name ?? standard.name,
    html: standard.html,
    css: standard.css,
    note: UPDATE_NOTE,
    baseVersion: latest
  });
  return { state: "UPDATED", version: saved.version, from: latest };
};
