import { z } from "../../../../common/validation/zod.js";
import { id, listQuery } from "../../../../common/validation/schemas.js";
import { CONSENT_CHANNELS, CONSENT_PURPOSES, CONSENT_STATUSES } from "../../shared/constants/privacy.constants.js";

const objectId = () => z.string().regex(/^[0-9a-f]{24}$/, "must be a valid id");

/* One decision: the purpose, given / refused / withdrawn, by which parent, how */
export const consentEntry = z.object({
  purpose: z.enum(CONSENT_PURPOSES),
  status: z.enum(CONSENT_STATUSES),
  givenByParentId: id().optional(),
  channel: z.enum(["ADMISSION_FORM", "PAPER_FORM", "OFFICE"]).optional(),
  /* A scanned signed form uploaded to the student's documents */
  evidenceFileId: objectId().optional()
});

export const consentValidators = {
  forStudent: { query: z.object({ studentId: id() }) },
  record: {
    body: z.object({
      studentId: id(),
      consents: z
        .array(consentEntry)
        .min(1)
        .max(CONSENT_PURPOSES.length)
        .refine(list => new Set(list.map(c => c.purpose)).size === list.length, "one decision per purpose"),
      channel: z.enum(CONSENT_CHANNELS.filter(c => !["PORTAL", "IMPORT", "LEGACY_DATE"].includes(c))).optional()
    })
  },
  overview: { query: listQuery({ sectionId: id().optional() }) }
};
