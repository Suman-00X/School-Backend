import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { inventoryItems } from "../models/item.schema.js";

/* What /api/v1/inventory/items answers (AUD-174). Quantities have up to 3 decimals */
export const InventoryItem = named(
  "InventoryItem",
  tableRow(inventoryItems).extend({
    category: z.object({ id: wire.id(), name: z.string() }),
    /* stockOnHand × averageUnitCost */
    stockValue: wire.money(),
    /* At or below the reorder level (never for a discontinued item) */
    isLowStock: z.boolean()
  })
);

/* One item: hasMovements fixes its unit (the edit form shows it read-only) */
export const InventoryItemDetail = named("InventoryItemDetail", InventoryItem.extend({ hasMovements: z.boolean() }));

export const itemResponses = { one: InventoryItemDetail, many: z.array(InventoryItem), removed: z.null() };
