import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { COPY_STATUSES, ITEM_TYPES } from "../../shared/constants/library.constants.js";
import { libraryBooks } from "../models/book.schema.js";

/* What /api/v1/library/books and /library/catalogue answer (AUD-174) */

const BookSubject = z.object({ id: wire.id(), subjectName: z.string(), subjectCode: z.string() }).nullable();

/* Copies by status; `total` is the collection (every copy not withdrawn) */
export const LibraryCopyCounts = named(
  "LibraryCopyCounts",
  z.object({
    total: z.number().int(),
    available: z.number().int(),
    issued: z.number().int(),
    onHold: z.number().int(),
    lost: z.number().int(),
    damaged: z.number().int(),
    withdrawn: z.number().int(),
    missing: z.number().int()
  })
);

/* The librarian's view of a title */
export const LibraryBook = named(
  "LibraryBook",
  tableRow(libraryBooks).extend({ subject: BookSubject, copies: LibraryCopyCounts, holdsWaiting: z.number().int() })
);

/* The catalogue every role browses: no internal notes, prices or sources */
export const CatalogueEntry = named(
  "CatalogueEntry",
  LibraryBook.pick({
    id: true,
    title: true,
    subtitle: true,
    authors: true,
    isbn: true,
    publisher: true,
    publishedYear: true,
    edition: true,
    language: true,
    category: true,
    itemType: true,
    subject: true,
    shelfLocation: true,
    description: true
  }).extend({
    availability: z.object({
      total: z.number().int(),
      available: z.number().int(),
      onLoan: z.number().int(),
      onHold: z.number().int(),
      holdsWaiting: z.number().int()
    }),
    /* Reference titles are read in the library */
    canBeBorrowed: z.boolean()
  })
);

/* GET /library/catalogue/:bookId: with its circulating copies */
export const CatalogueEntryDetail = named(
  "CatalogueEntryDetail",
  CatalogueEntry.extend({
    copies: z.array(
      z.object({
        accessionNumber: z.string(),
        status: z.enum(COPY_STATUSES),
        itemType: z.enum(ITEM_TYPES),
        /* While issued */
        dueDate: wire.date().nullable()
      })
    )
  })
);

export const bookResponses = {
  one: LibraryBook,
  many: z.array(LibraryBook),
  catalogue: z.array(CatalogueEntry),
  catalogueEntry: CatalogueEntryDetail,
  removed: z.null()
};
