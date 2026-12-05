import { z } from "../../../../common/validation/zod.js";

/* Helpers shared by the import definitions */

/* A yes/no upload option: multipart forms and query strings carry text ("true", "yes", "1") */
export const flag = () =>
  z.union([z.boolean(), z.string().trim().toLowerCase()]).transform((value, ctx) => {
    if (typeof value === "boolean") return value;
    if (["true", "yes", "1", "on"].includes(value)) return true;
    if (["false", "no", "0", "off", ""].includes(value)) return false;
    ctx.addIssue({ code: "custom", message: "must be true or false" });
    return z.NEVER;
  });

const plain = value =>
  String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

/* The same person by name (case and spacing do not matter) */
export const sameName = (a, b) => plain(a.firstName) === plain(b.firstName) && plain(a.lastName) === plain(b.lastName);

/* Money in a CSV cell: "4,500.00", "₹ 4500", "4500" -> 4500 (two decimals at most) */
export const amount = ({ positive = true } = {}) =>
  z
    .string()
    .transform(value => value.replace(/[₹,\s]|rs\.?|inr/gi, ""))
    .pipe(
      z
        .string()
        .regex(/^\d+(\.\d{1,2})?$/, "must be an amount such as 4500 or 4500.50")
        .transform(Number)
        .refine(n => !positive || n > 0, "must be more than 0")
        .refine(n => n <= 99_999_999.99, "is too large")
    );

/* An admission number as schools write it ("2019/0457", "adm26-0001"), in capitals */
export const admissionNumberField = () =>
  z
    .string()
    .trim()
    .toUpperCase()
    .max(30)
    .regex(/^[A-Z0-9][A-Z0-9/._-]*$/, "may hold letters, digits and / . _ - only");
