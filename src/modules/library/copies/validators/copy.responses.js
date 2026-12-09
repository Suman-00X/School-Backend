import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { libraryCopies } from "../models/copy.schema.js";
import { libraryBooks } from "../../books/models/book.schema.js";

/* What /api/v1/library/copies and /library/books/:bookId/copies answer (AUD-174).
   itemType null: the book's own type */
export const LibraryCopy = named("LibraryCopy", tableRow(libraryCopies));

export const LibraryCopyWithBook = named(
  "LibraryCopyWithBook",
  tableRow(libraryCopies).extend({
    book: tableRow(libraryBooks).pick({
      id: true,
      title: true,
      authors: true,
      isbn: true,
      shelfLocation: true,
      itemType: true
    })
  })
);

export const copyResponses = {
  one: LibraryCopyWithBook,
  many: z.array(LibraryCopyWithBook),
  forBook: z.array(LibraryCopy)
};
