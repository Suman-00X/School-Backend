/* What riding from a stop costs a month: its slab's fee when it has one, else its own (AUD-032).
   `stop.feeSlab` must be loaded (null when the stop has no slab). */
export const stopMonthlyFee = stop => (stop.feeSlab ? stop.feeSlab.monthlyFee : stop.monthlyFee);

/* The stop with effectiveMonthlyFee, the amount transport fee structures bill it at */
export const withFee = stop => ({ ...stop, effectiveMonthlyFee: stopMonthlyFee(stop) });
