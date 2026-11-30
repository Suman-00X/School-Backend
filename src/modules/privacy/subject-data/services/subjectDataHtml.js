/* The data held, as one readable HTML page (AUD-122): every section a heading, objects as
   label/value tables, lists as tables. Everything is escaped. */
const escape = value =>
  String(value ?? "").replace(
    /[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );

const words = key =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/^./, c => c.toUpperCase())
    .toLowerCase()
    .replace(/^./, c => c.toUpperCase());

const scalar = value =>
  value === null || value === undefined || value === ""
    ? "—"
    : typeof value === "object"
      ? JSON.stringify(value)
      : value;

const render = value => {
  if (Array.isArray(value)) {
    if (!value.length) return "<p>None.</p>";
    if (value.every(item => item && typeof item === "object" && !Array.isArray(item))) {
      const keys = [...new Set(value.flatMap(Object.keys))];
      return `<table><thead><tr>${keys.map(k => `<th>${escape(words(k))}</th>`).join("")}</tr></thead><tbody>${value
        .map(item => `<tr>${keys.map(k => `<td>${escape(scalar(item[k]))}</td>`).join("")}</tr>`)
        .join("")}</tbody></table>`;
    }
    return `<ul>${value.map(item => `<li>${escape(scalar(item))}</li>`).join("")}</ul>`;
  }
  if (value && typeof value === "object") {
    return `<table>${Object.entries(value)
      .map(
        ([k, v]) =>
          `<tr><th>${escape(words(k))}</th><td>${v && typeof v === "object" ? render(v) : escape(scalar(v))}</td></tr>`
      )
      .join("")}</table>`;
  }
  return `<p>${escape(scalar(value))}</p>`;
};

export const subjectDataHtml = (title, data) => {
  const { school, generatedAt, about: _about, ...sections } = data;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;color:#111}h1{font-size:20px}h2{font-size:16px;margin-top:24px}
table{border-collapse:collapse;margin:8px 0}th,td{border:1px solid #ccc;padding:4px 8px;text-align:left;vertical-align:top;font-size:13px}
th{background:#f4f4f5}</style></head><body>
<h1>${escape(title)}</h1><p>${escape(school ?? "")} · generated ${escape(generatedAt)}</p>
${Object.entries(sections)
  .map(([key, value]) => `<h2>${escape(words(key))}</h2>${render(value)}`)
  .join("\n")}
</body></html>`;
};
