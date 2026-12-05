import { numeric } from "drizzle-orm/pg-core";

/* Day counts that can be halves (leave days, loss-of-pay days) */
export const dayCount = name => numeric(name, { precision: 5, scale: 1, mode: "number" });
