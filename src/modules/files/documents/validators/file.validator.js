import { z } from "../../../../common/validation/zod.js";
import { id, listQuery, optionalText, patchBody } from "../../../../common/validation/schemas.js";
import { DIRECT_OWNER_TYPES, DOCUMENT_TYPE_KEYS } from "../../shared/constants/file.constants.js";

const objectId = () => z.string().regex(/^[0-9a-f]{24}$/, "must be a valid id");

/* Files uploaded through /files directly: student and staff records, general documents */

export const fileValidators = {
  upload: {
    body: z.object({
      ownerType: z.enum(DIRECT_OWNER_TYPES),
      /* Student or staff-member id; omit for GENERAL */
      ownerId: id().optional(),
      category: z.enum(["PHOTO", "DOCUMENT"]),
      /* Required for a student's or staff member's document; a photo is a PHOTOGRAPH */
      documentType: z.enum(DOCUMENT_TYPE_KEYS).optional(),
      /* For identity documents and address proofs: "true" confirms any Aadhaar in it is masked
         (multipart form fields are text) */
      aadhaarMasked: z
        .enum(["true", "false"])
        .transform(value => value === "true")
        .optional(),
      description: optionalText(300)
    })
  },
  /* Set the type of a file (older documents have none) or its description */
  update: {
    params: z.object({ fileId: objectId() }),
    body: patchBody(
      z.object({
        documentType: z.enum(DOCUMENT_TYPE_KEYS),
        aadhaarMasked: z.boolean().optional(),
        description: optionalText(300)
      })
    )
  },
  list: {
    query: listQuery({
      ownerType: z.enum(DIRECT_OWNER_TYPES).optional(),
      ownerId: z.string().max(64).optional(),
      category: z.enum(["PHOTO", "DOCUMENT"]).optional(),
      documentType: z.enum(DOCUMENT_TYPE_KEYS).optional()
    })
  },
  byId: { params: z.object({ fileId: objectId() }) }
};
