import { z } from "../../../../common/validation/zod.js";
import { COMMON_PASSWORDS, COMMON_WORDS } from "../constants/commonPasswords.constants.js";

/* The usual letter swaps, undone before the word list is checked (p@ssw0rd -> password) */
const UNSWAP = { "@": "a", 4: "a", 8: "b", 3: "e", 1: "i", "!": "i", 0: "o", $: "s", 5: "s", 7: "t" };

/* A password from the bundled list of common ones (AUD-169): one of the listed passwords, or
   a listed word with only digits and symbols around it ("Password@123", "2026welcome",
   "p@ssw0rd1"). Case does not matter. */
export const isCommonPassword = value => {
  const lower = String(value).normalize("NFKC").toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return true;
  const core = lower.replace(/^[^a-z]+|[^a-z]+$/g, "");
  if (COMMON_WORDS.has(core)) return true;
  /* The swaps may also sit at the ends ("p@ssw0rd1"): undo them first, then trim */
  const unswapped = lower.replace(/[@483!10$57]/g, c => UNSWAP[c]);
  const middle = lower.match(/[a-z].*[a-z]/)?.[0] ?? "";
  return COMMON_WORDS.has(middle.replace(/[@483!10$57]/g, c => UNSWAP[c])) || COMMON_PASSWORDS.has(unswapped);
};

/* Password policy: 8–128 characters with at least one letter and one digit, and not a common
   password. Length beats complexity rules; the upper bound protects the hash function. */
export const password = () =>
  z
    .string()
    .min(8, "must be at least 8 characters")
    .max(128, "must be at most 128 characters")
    .refine(value => /[A-Za-z]/.test(value) && /\d/.test(value), "must contain at least one letter and one digit")
    .refine(value => !isCommonPassword(value), "is too common and easy to guess. Choose a less common one");

export const schoolCode = () => z.string().trim().min(2).max(20);
