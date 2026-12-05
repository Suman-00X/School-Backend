/* Amounts as people read them in messages and payslips: "₹11,66,900.00" (Indian grouping) */
export const formatMoney = (amount, currency) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: currency ?? "INR" }).format(Number(amount ?? 0));
