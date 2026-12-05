import { z } from "../../../../common/validation/zod.js";
import { birthDate, date, email, optionalText, phone, text } from "../../../../common/validation/schemas.js";
import { EMPLOYMENT_TYPES, GENDERS, USERNAME_PATTERN } from "../constants/user.constants.js";

/* "" (an empty form field) means "not given" */
const blankAsMissing = schema => z.preprocess(v => (typeof v === "string" && !v.trim() ? undefined : v), schema);

/* An optional number from a form: "" (an emptied field) or null is stored as null, not as 0
   (which plain coercion makes of ""); anything else goes through `schema` (AR-INT3-1) */
export const optionalNumber = schema =>
  z.preprocess(v => (typeof v === "string" && !v.trim() ? null : v), schema.nullable().optional());

/* A school-issued sign-in name (AUD-013) */
export const username = () =>
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      USERNAME_PATTERN,
      "must be 3-40 lower-case letters, digits, dot, dash or underscore, starting with a letter or digit"
    );

/* Personal details of a user account, shared by every kind of person (staff and teachers:
   an email is required, it is how they sign in) */
export const personSchema = z.object({
  firstName: text(100),
  middleName: optionalText(100),
  lastName: text(100),
  email: email(),
  phone: phone().optional(),
  gender: z.enum(GENDERS).optional(),
  dob: birthDate().optional(),
  address: optionalText(500)
});

/* A student (AUD-013, PRIV-011): no email needed; a child may have no sign-in at all */
export const studentPersonSchema = personSchema.extend({
  email: blankAsMissing(email().optional()),
  phone: blankAsMissing(phone().optional())
});

/* A parent: an email or a mobile number, so the school can reach them and they can sign in */
export const parentPersonSchema = studentPersonSchema.refine(person => person.email || person.phone, {
  path: ["phone"],
  message: "or email is required: the school needs a way to reach the parent"
});

/* Changing an account: email and phone may be cleared (null; the service allows an account
   without email for students and parents only), username set or cleared */
export const accountUpdateSchema = personSchema.extend({
  email: email().nullable(),
  phone: phone().nullable(),
  username: username().nullable()
});

/* Employment details shared by staff and teachers */
export const employmentSchema = z.object({
  qualification: optionalText(255),
  joiningDate: date().optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  bloodGroup: optionalText(10),
  description: optionalText()
});
