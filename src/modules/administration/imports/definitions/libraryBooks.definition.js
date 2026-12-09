import { conflict } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { z } from "../../../../common/validation/zod.js";
import { date, optionalText, text } from "../../../../common/validation/schemas.js";
import { bookService } from "../../../library/books/index.js";
import { copyService } from "../../../library/copies/index.js";
import { ITEM_TYPES } from "../../../library/shared/index.js";
import { isbn } from "../../../library/shared/index.js";
import { amount } from "./shared.js";

/* The library's books and copies (AUD-031): one row per physical copy. The copy's old
   accession number is kept as its barcode, so the label already on the book scans at the desk;
   the copy also gets the library's own accession number (ACC-000001…). The title is matched by
   ISBN, else by title and first author, so many copies of a title make one catalogue entry. A
   copy whose old number is already in the library is skipped. */

const FIELDS = [
  { field: "title", label: "Title", required: true, synonyms: ["title", "book title", "name of book", "book name"] },
  {
    field: "accessionNumber",
    label: "Old accession number",
    required: true,
    synonyms: ["accession number", "accession no", "acc no", "book no", "barcode", "copy number"],
    hint: "Kept as the copy's barcode"
  },
  {
    field: "authors",
    label: "Authors",
    synonyms: ["author", "authors", "writer", "author name"],
    hint: "Several separated by ;"
  },
  { field: "isbn", label: "ISBN", synonyms: ["isbn", "isbn no", "isbn number"] },
  { field: "publisher", label: "Publisher", synonyms: ["publisher", "publication"] },
  { field: "publishedYear", label: "Year published", synonyms: ["year", "published year", "year of publication"] },
  { field: "edition", label: "Edition", synonyms: ["edition"] },
  { field: "language", label: "Language", synonyms: ["language", "medium"] },
  { field: "category", label: "Category", synonyms: ["category", "subject", "genre", "section"] },
  {
    field: "itemType",
    label: "Item type",
    synonyms: ["item type", "type", "material type"],
    hint: `${ITEM_TYPES.join(", ")} (default BOOK)`
  },
  { field: "shelfLocation", label: "Shelf", synonyms: ["shelf", "shelf location", "rack", "location", "almirah"] },
  { field: "price", label: "Price", synonyms: ["price", "cost", "value", "rate"] },
  { field: "acquiredOn", label: "Acquired on", synonyms: ["acquired on", "purchase date", "date of purchase", "date"] },
  { field: "source", label: "Source", synonyms: ["source", "vendor", "supplier", "donated by", "bill no"] }
];

export const libraryBookRowSchema = z.object({
  title: text(300),
  accessionNumber: z.string().trim().min(1).max(40),
  authors: z
    .string()
    .optional()
    .transform(value =>
      (value ?? "")
        .split(";")
        .map(a => a.trim())
        .filter(Boolean)
    )
    .pipe(z.array(text(200)).max(20)),
  isbn: isbn().optional(),
  publisher: optionalText(200),
  publishedYear: z
    .string()
    .regex(/^\d{4}$/, "must be a year such as 2019")
    .transform(Number)
    .optional(),
  edition: optionalText(50),
  language: optionalText(50),
  category: optionalText(100),
  itemType: z
    .string()
    .trim()
    .toUpperCase()
    .pipe(z.enum(ITEM_TYPES, { error: `must be one of ${ITEM_TYPES.join(", ")}` }))
    .optional(),
  shelfLocation: optionalText(50),
  price: amount({ positive: false }).optional(),
  acquiredOn: date().optional(),
  source: optionalText(200)
});

/* The same title in the file and the catalogue: by ISBN, else title and first author */
const titleKey = row => `${row.title.toLowerCase()}|${(row.authors[0] ?? "").toLowerCase()}`;
const bookKey = row => (row.isbn ? `isbn:${row.isbn}` : `title:${titleKey(row)}`);

export const libraryBooksImport = {
  type: "LIBRARY_BOOKS",
  slug: "library-books",
  label: "Library books",
  description: "Books and their copies from the old library register, one row per copy",
  permission: "library",
  fields: () => FIELDS,
  template: [
    ["title", () => "Wings of Fire"],
    ["accessionNumber", () => "4512"],
    ["authors", () => "A. P. J. Abdul Kalam; Arun Tiwari"],
    ["isbn", () => "978-81-7371-146-6"],
    ["publisher", () => "Universities Press"],
    ["publishedYear", () => "1999"],
    ["edition", () => ""],
    ["language", () => "English"],
    ["category", () => "Biography"],
    ["itemType", () => "BOOK"],
    ["shelfLocation", () => "B-2"],
    ["price", () => "295.00"],
    ["acquiredOn", today => `${Number(today.slice(0, 4)) - 3}-06-15`],
    ["source", () => "Donated"]
  ],
  uploadOptions: z.object({}),
  resolveOptions: async () => ({}),
  rowSchema: () => libraryBookRowSchema,

  load: async (ctx, _options, rows) => {
    const books = await bookService.findForImport(ctx, {
      isbns: [...new Set(rows.map(r => r.isbn).filter(Boolean))],
      titles: [...new Set(rows.map(r => r.title.toLowerCase()))]
    });
    const known = new Map();
    for (const book of books) {
      if (book.isbn) known.set(`isbn:${book.isbn}`, book.id);
      known.set(`title:${book.title.toLowerCase()}|${(book.authors[0] ?? "").toLowerCase()}`, book.id);
    }
    const copies = await copyService.findByBarcodes(ctx, [...new Set(rows.map(r => r.accessionNumber))]);
    return {
      known,
      held: new Map(copies.map(c => [c.barcode, c.accessionNumber])),
      today: await tenantToday(ctx.tenantId),
      fileNumbers: new Map(),
      created: { books: 0, copies: 0 }
    };
  },

  check: (ctx, row, context, _options, { rowNumber }) => {
    const above = context.fileNumbers.get(row.accessionNumber);
    if (above) throw conflict(`Accession number ${row.accessionNumber} is also on row ${above} of this file`);
    context.fileNumbers.set(row.accessionNumber, rowNumber);
    const held = context.held.get(row.accessionNumber);
    if (held) return { action: "SKIP", message: `Already in the library as ${held}: skipped` };
    if (row.acquiredOn && row.acquiredOn > context.today) throw conflict("acquiredOn cannot be in the future");
    const bookId = context.known.get(bookKey(row)) ?? (row.isbn ? null : context.known.get(`title:${titleKey(row)}`));
    return { action: "CREATE", bookId: bookId ?? null, key: bookKey(row) };
  },

  /* The context learns what the row created only once all of it is written: a row that fails
     half-way is rolled back whole (the import runs each row in a savepoint) */
  apply: async (ctx, row, plan, context) => {
    let bookId = plan.bookId ?? context.known.get(plan.key);
    const newBook = !bookId;
    if (newBook) {
      const book = await bookService.create(ctx, {
        title: row.title,
        authors: row.authors,
        isbn: row.isbn ?? null,
        publisher: row.publisher,
        publishedYear: row.publishedYear,
        edition: row.edition,
        language: row.language,
        category: row.category,
        itemType: row.itemType,
        shelfLocation: row.shelfLocation
      });
      bookId = book.id;
    }
    const { copies } = await copyService.addCopies(ctx, bookId, {
      count: 1,
      barcode: row.accessionNumber,
      price: row.price,
      acquiredOn: row.acquiredOn,
      source: row.source
    });
    if (newBook) {
      context.known.set(plan.key, bookId);
      context.known.set(`title:${titleKey(row)}`, bookId);
      context.created.books++;
    }
    context.held.set(row.accessionNumber, copies[0].accessionNumber);
    context.created.copies++;
    return {};
  },

  finish: async (_ctx, _options, context) => ({ library: { ...context.created } })
};
