/* Small list helpers shared by every module (AUD-150) */

/* groupBy(rows, row => row.sectionId) -> Map(sectionId -> [rows...]), groups in first-seen order */
export const groupBy = (items, keyOf) => {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
};

/* The distinct values, in first-seen order: unique(["a", "b", "a"]) -> ["a", "b"] */
export const unique = list => [...new Set(list)];
