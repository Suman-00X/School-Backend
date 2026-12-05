/* Readers for env.config.js: each reads one variable, and a value that does not parse is
   added to `problems` (reported together when env.config.js has read everything) */
export const problems = [];

export const str = (key, fallback = undefined) => process.env[key]?.trim() || fallback;
export const list = key =>
  str(key)
    ? str(key)
        .split(",")
        .map(v => v.trim())
        .filter(Boolean)
    : [];

/* A count or duration: a whole number >= min (default 0) */
export const nonNegative = (key, fallback, { min = 0 } = {}) => {
  const raw = str(key);
  if (raw === undefined) return fallback;
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < min) {
    problems.push(`${key} must be a whole number of ${min} or more (got "${raw}")`);
    return fallback;
  }
  return value;
};
export const num = nonNegative;
/* At least 1 (limits, sizes, timeouts that cannot be off) */
export const positive = (key, fallback) => nonNegative(key, fallback, { min: 1 });
export const oneOf = (key, allowed, fallback) => {
  const value = str(key, fallback);
  if (!allowed.includes(value)) {
    problems.push(`${key} must be one of ${allowed.join(", ")} (got "${value}")`);
    return fallback;
  }
  return value;
};
/* Every variable starting with the prefix, as { REST_OF_NAME: value } (template ids) */
export const prefixed = prefix =>
  Object.fromEntries(
    Object.entries(process.env)
      .filter(([key, value]) => key.startsWith(prefix) && value?.trim())
      .map(([key, value]) => [key.slice(prefix.length), value.trim()])
  );
/* A fraction from 0 to 1 */
export const ratio = (key, fallback) => {
  const raw = str(key);
  if (raw === undefined) return fallback;
  const value = /^(0(\.\d+)?|1(\.0+)?|\.\d+)$/.test(raw) ? Number(raw) : NaN;
  if (Number.isNaN(value)) {
    problems.push(`${key} must be a number from 0 to 1 (got "${raw}")`);
    return fallback;
  }
  return value;
};
export const flag = key => {
  const value = oneOf(key, ["true", "false"], "false");
  return value === "true";
};
