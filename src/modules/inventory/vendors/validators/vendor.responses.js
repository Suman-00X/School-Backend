import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { inventoryVendors } from "../models/vendor.schema.js";

/* What /api/v1/inventory/vendors answers (AUD-174) */
export const InventoryVendor = named("InventoryVendor", tableRow(inventoryVendors));

export const vendorResponses = { one: InventoryVendor, many: z.array(InventoryVendor), removed: z.null() };
