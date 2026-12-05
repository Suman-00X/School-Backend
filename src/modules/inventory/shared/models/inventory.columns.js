import { numeric } from "drizzle-orm/pg-core";

/* Stock quantities: numeric(12,3), so 0.25 KG or 1.5 LITRE are exact */
export const quantity = name => numeric(name, { precision: 12, scale: 3, mode: "number" });
