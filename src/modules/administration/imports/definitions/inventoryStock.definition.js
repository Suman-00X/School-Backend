import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { z } from "../../../../common/validation/zod.js";
import { date, optionalText, text } from "../../../../common/validation/schemas.js";
import { categoryService } from "../../../inventory/categories/index.js";
import { itemService } from "../../../inventory/items/index.js";
import { COUNTABLE_UNITS, UNITS } from "../../../inventory/shared/index.js";
import { stockService } from "../../../inventory/stock/index.js";
import { amount } from "./shared.js";

/* Stock items with their opening stock (AUD-031): each row adds an item (its category is
   created when the school has none by that name) and, for a quantity above 0, one RECEIPT
   movement dated as of the stock take ("Opening stock", reference OPENING-STOCK) at the unit
   cost given, so the stock ledger starts from the counted balance. An SKU already in the
   inventory is skipped. */

const UNIT_ALIASES = {
  PC: "PCS",
  PIECE: "PCS",
  PIECES: "PCS",
  NOS: "PCS",
  NO: "PCS",
  BOXES: "BOX",
  PACKS: "PACK",
  PACKET: "PACK",
  KGS: "KG",
  GM: "G",
  GRAM: "G",
  GRAMS: "G",
  L: "LITRE",
  LTR: "LITRE",
  LITER: "LITRE",
  LITRES: "LITRE",
  M: "METRE",
  MTR: "METRE",
  METER: "METRE",
  METRES: "METRE",
  SETS: "SET",
  REAMS: "REAM"
};

const FIELDS = [
  { field: "sku", label: "SKU", required: true, synonyms: ["sku", "item code", "code", "item no", "product code"] },
  { field: "name", label: "Item name", required: true, synonyms: ["name", "item", "item name", "description"] },
  { field: "category", label: "Category", required: true, synonyms: ["category", "group", "item group", "type"] },
  {
    field: "unit",
    label: "Unit",
    required: true,
    synonyms: ["unit", "uom", "unit of measure"],
    hint: UNITS.join(", ")
  },
  {
    field: "quantity",
    label: "Opening quantity",
    synonyms: ["quantity", "qty", "opening stock", "opening quantity", "stock", "balance", "closing stock"]
  },
  { field: "unitCost", label: "Unit cost", synonyms: ["unit cost", "rate", "cost", "price", "unit price"] },
  { field: "reorderLevel", label: "Reorder level", synonyms: ["reorder level", "minimum stock", "min qty", "reorder"] },
  { field: "location", label: "Location", synonyms: ["location", "store", "rack", "room"] }
];

const quantity = () =>
  z
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,3})?$/, "must be a quantity such as 12 or 2.5")
    .transform(Number)
    .refine(n => n <= 999_999_999, "is too large");

export const inventoryStockRowSchema = z.object({
  sku: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9._/-]{0,39}$/, "must be 1-40 letters, digits, ., _, / or -"),
  name: text(150),
  category: text(100),
  unit: z
    .string()
    .trim()
    .toUpperCase()
    .transform(value => UNIT_ALIASES[value.replace(/\.$/, "")] ?? value)
    .pipe(z.enum(UNITS, { error: `must be one of ${UNITS.join(", ")}` })),
  quantity: quantity().optional(),
  unitCost: amount({ positive: false }).optional(),
  reorderLevel: quantity().optional(),
  location: optionalText(100)
});

export const inventoryStockImport = {
  type: "INVENTORY_STOCK",
  slug: "inventory-stock",
  label: "Inventory opening stock",
  description: "Stock items with what is on the shelf, as the stock ledger's opening balance",
  permission: "inventory",
  optionsDescription: [
    { option: "asOfDate", label: "Date of the stock take (default: today); the opening receipts carry it" }
  ],
  fields: () => FIELDS,
  template: [
    ["sku", () => "NB-200"],
    ["name", () => "Notebook, 200 pages"],
    ["category", () => "Stationery"],
    ["unit", () => "PCS"],
    ["quantity", () => "350"],
    ["unitCost", () => "42.50"],
    ["reorderLevel", () => "50"],
    ["location", () => "Store room 1"]
  ],
  uploadOptions: z.object({ asOfDate: date().optional() }),

  resolveOptions: async (ctx, { asOfDate }) => {
    const today = await tenantToday(ctx.tenantId);
    if (asOfDate && asOfDate > today) throw unprocessable("asOfDate cannot be in the future");
    return { asOfDate: asOfDate ?? today };
  },

  rowSchema: () => inventoryStockRowSchema,

  load: async (ctx, _options, rows) => {
    const items = await itemService.findBySkus(ctx, [...new Set(rows.map(r => r.sku))]);
    return { known: new Set(items.map(i => i.sku)), fileSkus: new Map(), categories: new Map() };
  },

  check: (ctx, row, context, _options, { rowNumber }) => {
    const above = context.fileSkus.get(row.sku);
    if (above) throw conflict(`SKU ${row.sku} is also on row ${above} of this file`);
    context.fileSkus.set(row.sku, rowNumber);
    if (context.known.has(row.sku)) {
      return { action: "SKIP", message: `SKU ${row.sku} is already in the inventory: skipped` };
    }
    if (COUNTABLE_UNITS.includes(row.unit)) {
      for (const field of ["quantity", "reorderLevel"]) {
        if (row[field] !== undefined && !Number.isInteger(row[field])) {
          throw unprocessable(`${field} must be a whole number for an item counted in ${row.unit}`);
        }
      }
    }
    return { action: "CREATE" };
  },

  /* The context learns what the row created only once all of it is written: a row that fails
     half-way is rolled back whole (the import runs each row in a savepoint) */
  apply: async (ctx, row, _plan, context, options) => {
    const key = row.category.toLowerCase();
    const categoryId = context.categories.get(key) ?? (await categoryService.ensure(ctx, row.category)).id;
    const item = await itemService.create(ctx, {
      sku: row.sku,
      name: row.name,
      categoryId,
      unit: row.unit,
      reorderLevel: row.reorderLevel ?? 0,
      location: row.location
    });
    if (row.quantity) {
      await stockService.record(ctx, item.id, {
        type: "RECEIPT",
        quantity: row.quantity,
        unitCost: row.unitCost ?? 0,
        reason: "Opening stock",
        reference: "OPENING-STOCK",
        movementDate: options.asOfDate
      });
    }
    context.categories.set(key, categoryId);
    context.known.add(row.sku);
    return { value: Math.round((row.quantity ?? 0) * (row.unitCost ?? 0) * 100) / 100 };
  },

  finish: async (_ctx, options, _context, applied) => ({
    openingStock: {
      items: applied.length,
      value: Math.round(applied.reduce((total, { result }) => total + result.value * 100, 0)) / 100,
      asOfDate: options.asOfDate
    }
  })
};
