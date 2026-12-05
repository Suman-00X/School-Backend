/* Single-use links sent by email, and the one-time codes of first sign-in slips (AUD-013) */
export const TOKEN_PURPOSES = ["INVITE", "RESET", "FIRST_SIGN_IN"];

export const TOKEN_TTL_HOURS = { INVITE: 7 * 24, RESET: 1 };

/* Same message for an unknown email, wrong password or unknown school: no account probing */
export const BAD_CREDENTIALS = "The email or password is incorrect";
