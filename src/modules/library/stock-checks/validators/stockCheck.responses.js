import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { COPY_STATUSES, SCAN_RESULTS } from "../../shared/constants/library.constants.js";
import { libraryStockChecks, libraryStockCheckScans } from "../models/stockCheck.schema.js";

/* What /api/v1/library/stock-checks answers (AUD-174) */
export const StockCheckSummary = named(
  "StockCheckSummary",
  z.object({
    expected: z.number().int(),
    found: z.number().int(),
    missing: z.number().int(),
    unexpected: z.number().int(),
    unknown: z.number().int()
  })
);

export const StockCheck = named("StockCheck", tableRow(libraryStockChecks));

export const StockCheckDetail = named(
  "StockCheckDetail",
  tableRow(libraryStockChecks).extend({ summary: StockCheckSummary })
);

export const StockCheckScanResult = named(
  "StockCheckScanResult",
  z.object({
    results: z.array(
      z.object({
        code: z.string(),
        result: z.enum(SCAN_RESULTS),
        /* Already scanned in this check */
        repeated: z.boolean(),
        accessionNumber: z.string().nullable(),
        title: z.string().nullable(),
        copyStatus: z.enum(COPY_STATUSES).nullable()
      })
    ),
    summary: StockCheckSummary
  })
);

/* GET …/missing: an open check lists copies with their book's title and shelf; a closed one
   lists the MISSING copies with their book */
export const StockCheckMissingCopy = named(
  "StockCheckMissingCopy",
  z.object({
    id: wire.id(),
    bookId: wire.id(),
    accessionNumber: z.string(),
    barcode: z.string().nullable(),
    status: z.enum(COPY_STATUSES),
    title: z.string().optional(),
    shelfLocation: z.string().nullable().optional(),
    book: z.object({ id: wire.id(), title: z.string(), shelfLocation: z.string().nullable() }).optional()
  })
);

/* GET …/unexpected: scans of copies not expected on the shelf, and unknown codes */
export const StockCheckScan = named(
  "StockCheckScan",
  tableRow(libraryStockCheckScans).extend({
    copy: z
      .object({
        id: wire.id(),
        accessionNumber: z.string(),
        status: z.enum(COPY_STATUSES),
        book: z.object({ id: wire.id(), title: z.string() }).nullable()
      })
      .nullable()
  })
);

export const stockCheckResponses = {
  one: StockCheckDetail,
  many: z.array(StockCheck),
  scans: StockCheckScanResult,
  missing: z.array(StockCheckMissingCopy),
  unexpected: z.array(StockCheckScan)
};
