import { notFound } from "../../../../common/http/errors.js";
import { feeBalancesImport } from "./feeBalances.definition.js";
import { inventoryStockImport } from "./inventoryStock.definition.js";
import { libraryBooksImport } from "./libraryBooks.definition.js";
import { pastPaymentsImport } from "./pastPayments.definition.js";
import { staffImport } from "./staff.definition.js";
import { studentsImport } from "./students.definition.js";

/* Every kind of import (AUD-031). A definition gives the fields with their usual column names,
   the template, the upload options, the row validator, and how a row is checked (load + check:
   read-only, also the dry run) and written (apply). See students.definition.js. */
export const IMPORT_DEFINITIONS = [
  studentsImport,
  staffImport,
  feeBalancesImport,
  pastPaymentsImport,
  libraryBooksImport,
  inventoryStockImport
];

const byType = new Map(IMPORT_DEFINITIONS.map(d => [d.type, d]));

export const definitionOf = type => {
  const definition = byType.get(type);
  if (!definition) throw notFound("Import type");
  return definition;
};
