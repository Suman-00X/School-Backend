import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import { DOCUMENT_TYPE_KEYS, FILE_CATEGORIES, OWNER_TYPES } from "../../shared/constants/file.constants.js";

/* What /api/v1/files answers, and the attachments other modules list (AUD-174). The bytes are
   fetched through a short-lived download link, never from these records */
export const StoredFile = named(
  "StoredFile",
  z.object({
    id: wire.objectId(),
    tenantId: z.string(),
    ownerType: z.enum(OWNER_TYPES),
    ownerId: z.string(),
    category: z.enum(FILE_CATEGORIES),
    /* Student and staff files: what the paper is (files from before types existed have none) */
    documentType: z.enum(DOCUMENT_TYPE_KEYS).optional(),
    fileName: z.string(),
    contentType: z.string(),
    /* Bytes */
    size: z.number().int(),
    /* SHA-256 */
    checksum: z.string(),
    uploadedBy: z.string(),
    description: z.string().optional(),
    createdAt: wire.dateTime(),
    updatedAt: wire.dateTime()
  })
);

/* /api/v1/files: with the record it belongs to and who uploaded it, by name */
export const StoredFileNamed = named(
  "StoredFileNamed",
  StoredFile.extend({ ownerName: z.string().nullable(), uploadedByName: z.string().nullable() })
);

/* A short-lived link to the file's bytes */
export const FileDownloadLink = named(
  "FileDownloadLink",
  z.object({ url: z.string(), fileName: z.string(), contentType: z.string(), expiresAt: wire.dateTime() })
);

export const fileResponses = {
  one: StoredFileNamed,
  many: z.array(StoredFileNamed),
  attachment: StoredFile,
  attachments: z.array(StoredFile),
  downloadLink: FileDownloadLink,
  removed: z.null()
};
