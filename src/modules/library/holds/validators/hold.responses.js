import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { ITEM_TYPES } from "../../shared/constants/library.constants.js";
import { libraryHolds } from "../models/hold.schema.js";

/* What /api/v1/library/holds and /library/my-holds answer (AUD-174) */
export const LibraryHold = named(
  "LibraryHold",
  tableRow(libraryHolds).extend({
    book: z.object({ id: wire.id(), title: z.string(), authors: z.array(z.string()), itemType: z.enum(ITEM_TYPES) }),
    /* The copy kept for the borrower, once one is */
    copy: z.object({ id: wire.id(), accessionNumber: z.string() }).nullable(),
    borrower: z.object({
      id: wire.id(),
      firstName: z.string(),
      lastName: z.string(),
      role: z.string(),
      name: z.string()
    }),
    /* Waiting holds only: 1 = next in line */
    queuePosition: z.number().int().nullable()
  })
);

export const holdResponses = { one: LibraryHold, many: z.array(LibraryHold) };
