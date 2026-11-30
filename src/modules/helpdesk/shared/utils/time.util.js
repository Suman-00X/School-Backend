const HOUR_MS = 60 * 60 * 1000;

/* `hours` after `from` (the reopen window, the auto-close) */
export const addHours = (from, hours) => new Date(new Date(from).getTime() + hours * HOUR_MS);
