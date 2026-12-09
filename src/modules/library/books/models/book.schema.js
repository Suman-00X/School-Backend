import { relations, sql } from "drizzle-orm";
import { check, index, integer, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { activeRows, baseColumns } from "../../../../common/database/columns.js";
import { searchList, trigramIndex } from "../../../../common/database/search.js";
import { subjects } from "../../../academics/subjects/models/index.js";
import { ITEM_TYPES } from "../../shared/constants/library.constants.js";

export const libraryItemType = pgEnum("library_item_type", ITEM_TYPES);

/* A title in the catalogue. Physical copies are library_copies. */
export const libraryBooks = pgTable(
  "library_books",
  {
    ...baseColumns(),
    title: text("title").notNull(),
    subtitle: text("subtitle"),
    authors: text("authors")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /* Normalized: digits (and a final X for ISBN-10), no hyphens */
    isbn: text("isbn"),
    publisher: text("publisher"),
    publishedYear: integer("published_year"),
    edition: text("edition"),
    language: text("language"),
    category: text("category"),
    /* Decides the circulation rule; a copy may override it (e.g. one reference copy) */
    itemType: libraryItemType("item_type").notNull().default("BOOK"),
    subjectId: uuid("subject_id").references(() => subjects.id),
    shelfLocation: text("shelf_location"),
    description: text("description"),
    /* Staff only: never shown in the public catalogue */
    internalNotes: text("internal_notes")
  },
  t => [
    uniqueIndex("library_books_tenant_isbn_uq")
      .on(t.tenantId, t.isbn)
      .where(sql`${activeRows(t)} AND ${t.isbn} IS NOT NULL`),
    index("library_books_tenant_title_idx").on(t.tenantId, t.title),
    index("library_books_tenant_category_idx").on(t.tenantId, t.category),
    index("library_books_subject_idx").on(t.subjectId),
    check("library_books_year_chk", sql`${t.publishedYear} IS NULL OR ${t.publishedYear} BETWEEN 1000 AND 9999`),
    check("library_books_isbn_chk", sql`${t.isbn} IS NULL OR ${t.isbn} ~ '^([0-9]{9}[0-9X]|[0-9]{13})$'`),
    /* ?q= by part of the title, an author or the ISBN (AUD-086, common/database/search.js) */
    trigramIndex("library_books_title_trgm_idx", t.title),
    trigramIndex("library_books_authors_trgm_idx", searchList(t.authors)),
    trigramIndex("library_books_isbn_trgm_idx", t.isbn)
  ]
);

export const libraryBooksRelations = relations(libraryBooks, ({ one }) => ({
  subject: one(subjects, { fields: [libraryBooks.subjectId], references: [subjects.id] })
}));
