/* Display formatting shared by every module (AUD-150): one way to write a person's name,
   a count and an amount. Callers that want another fallback add it: `fullName(user) || null`,
   `fullName(user) || "Someone"`. */

/* { firstName: "Asha", lastName: "Rao" } -> "Asha Rao"; "" when there is no person */
export const fullName = person => [person?.firstName, person?.lastName].filter(Boolean).join(" ");

/* With the middle name, as on certificates and government returns: "Asha Devi Rao" */
export const fullNameWithMiddle = person =>
  [person?.firstName, person?.middleName, person?.lastName].filter(Boolean).join(" ");

/* A printed field: "-" when there is no value */
export const dash = value => (value === null || value === undefined || value === "" ? "-" : String(value));

/* plural(1, "book") -> "1 book", plural(3, "book") -> "3 books", plural(2, "child", "children") */
export const plural = (count, noun, nouns = `${noun}s`) => `${count} ${count === 1 ? noun : nouns}`;

/* Amounts as people read them on receipts, payslips and messages: "₹11,66,900.00" (Indian
   grouping). The PDFs embed Unicode fonts (common/export/fonts.js), so currency symbols print. */
export const formatMoney = (amount, currency) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: currency ?? "INR" }).format(Number(amount ?? 0));

/* An amount with two decimals and no grouping, for audit summaries and plain text: 12 -> "12.00" */
export const amountText = amount => Number(amount ?? 0).toFixed(2);
