/* Indian mobile numbers (AUD-013, AUD-033). Phone sign-in, SMS and WhatsApp use one form:
   E.164, "+91" and ten digits starting with 6-9. People type numbers in many ways
   ("098765 43210", "+91-98765-43210", "919876543210"); anything that is not an Indian
   mobile number is null (a landline, a foreign number, a typo).
   The same rule exists in SQL as users.phone_e164 (migration 0075): keep the two in step. */
export const indianMobile = value => {
  const digits = String(value ?? "").replace(/[\s().-]/g, "");
  const match = /^\+91([6-9]\d{9})$/.exec(digits) ?? /^91([6-9]\d{9})$/.exec(digits) ?? /^0?([6-9]\d{9})$/.exec(digits);
  return match ? `+91${match[1]}` : null;
};

/* Only the digits of a number as typed: "+91 98765-43210" -> "919876543210" */
export const phoneDigits = value => String(value ?? "").replace(/\D/g, "");

/* "+919876543210" -> "919876543210" (gateways that want no "+") */
export const withoutPlus = e164 => String(e164).replace(/^\+/, "");

/* For logs and screens: "+91******3210" */
export const maskPhone = value => {
  const text = String(value ?? "");
  return text.length > 4 ? `${text.slice(0, 3)}${"*".repeat(Math.max(0, text.length - 7))}${text.slice(-4)}` : "****";
};
