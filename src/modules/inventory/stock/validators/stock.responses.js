import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { stockMovements } from "../models/stockMovement.schema.js";
import { inventoryItems } from "../../items/models/item.schema.js";

/* What /api/v1/inventory/movements and /inventory/items/:itemId/movements answer (AUD-174) */
const Person = z.object({ id: wire.id(), firstName: z.string(), lastName: z.string(), role: z.string() });

export const StockMovement = named(
  "StockMovement",
  tableRow(stockMovements).extend({
    item: tableRow(inventoryItems).pick({
      id: true,
      sku: true,
      name: true,
      unit: true,
      stockOnHand: true,
      averageUnitCost: true
    }),
    /* Receipts */
    vendor: z.object({ id: wire.id(), name: z.string() }).nullable(),
    /* Issues to a person */
    issuedToUser: Person.nullable(),
    creator: Person.nullable()
  })
);

export const stockResponses = { one: StockMovement, many: z.array(StockMovement) };
