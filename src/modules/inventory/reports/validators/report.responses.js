import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { inventoryItems } from "../../items/models/item.schema.js";

/* What /api/v1/inventory/reports answers as JSON (AUD-174; ?format=csv|xlsx sends a file) */
export const InventoryLowStock = named(
  "InventoryLowStock",
  z.object({
    asOf: wire.date(),
    items: z.array(
      tableRow(inventoryItems)
        .pick({
          id: true,
          sku: true,
          name: true,
          unit: true,
          location: true,
          stockOnHand: true,
          reorderLevel: true,
          averageUnitCost: true
        })
        .extend({
          categoryName: z.string(),
          shortfall: z.number(),
          /* The last receipt, if any */
          lastVendor: z.string().nullable(),
          lastUnitCost: wire.money().nullable(),
          lastReceivedOn: wire.date().nullable()
        })
    )
  })
);

export const InventoryValuation = named(
  "InventoryValuation",
  z.object({
    asOf: wire.date(),
    currency: z.string(),
    categories: z.array(
      z.object({
        categoryId: wire.id(),
        categoryName: z.string(),
        itemCount: z.number().int(),
        itemsInStock: z.number().int(),
        stockValue: wire.money()
      })
    ),
    itemCount: z.number().int(),
    totalValue: wire.money()
  })
);

export const InventoryConsumption = named(
  "InventoryConsumption",
  z.object({
    from: wire.date(),
    to: wire.date(),
    items: z.array(
      z.object({
        id: wire.id(),
        sku: z.string(),
        name: z.string(),
        categoryName: z.string(),
        unit: z.string(),
        issuedQuantity: z.number(),
        issuedValue: wire.money(),
        returnedQuantity: z.number(),
        returnedValue: wire.money(),
        netQuantity: z.number(),
        netValue: wire.money()
      })
    ),
    totals: z.object({ issuedValue: wire.money(), returnedValue: wire.money(), netValue: wire.money() })
  })
);

export const inventoryReportResponses = {
  lowStock: InventoryLowStock,
  valuation: InventoryValuation,
  consumption: InventoryConsumption
};
