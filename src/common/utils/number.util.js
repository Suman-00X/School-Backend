/* Plain number helpers for marks, percentages and counts (AUD-150). Money is not a plain
   number: use common/money/money.js (integer paise) for amounts. */

/* 2.345 -> 2.35 (Math.round on the scaled value; for a result policy's rounding mode use
   academics' roundTo) */
export const round2 = value => Math.round(value * 100) / 100;

/* sumOf([1, 2.5]) -> 3.5 */
export const sumOf = values => values.reduce((total, value) => total + value, 0);
