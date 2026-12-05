/* Column mapping for CSV imports. Each import type lists its fields with the column names
   schools commonly use for them (administration/imports/definitions). Matching ignores case,
   spaces and punctuation: "Date of Birth" = "dateofbirth". */

const normalise = text =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/* Best guess: field -> column header. Each column is used at most once; exact field
   names win over synonyms, so the template's own headers always map. */
export const suggestMapping = (fields, headers) => {
  const byKey = new Map(headers.map(header => [normalise(header), header]));
  const used = new Set();
  const mapping = {};
  const take = (field, header) => {
    if (!header || used.has(header) || mapping[field]) return;
    mapping[field] = header;
    used.add(header);
  };
  for (const { field, label } of fields) take(field, byKey.get(normalise(field)) ?? byKey.get(normalise(label)));
  for (const { field, synonyms = [] } of fields) for (const name of synonyms) take(field, byKey.get(normalise(name)));
  return mapping;
};

/* A row (array of cells) as a field object under a mapping */
export const applyMapping = (headers, mapping, cells) => {
  const index = new Map(headers.map((header, i) => [header, i]));
  return Object.fromEntries(Object.entries(mapping).map(([field, header]) => [field, cells[index.get(header)]]));
};

export const missingRequired = (fields, mapping) => fields.filter(f => f.required && !mapping[f.field]);
