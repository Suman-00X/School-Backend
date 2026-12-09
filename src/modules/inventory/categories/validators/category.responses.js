import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { inventoryCategories } from "../models/category.schema.js";

/* What /api/v1/inventory/categories answers (AUD-174) */
export const InventoryCategory = named("InventoryCategory", tableRow(inventoryCategories));

export const categoryResponses = { one: InventoryCategory, many: z.array(InventoryCategory), removed: z.null() };
