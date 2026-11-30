/* School-authored HTML and CSS (certificate and report card formats) cut down to an allowlist
   (AR-C2A-7): layout and text formatting only. No script, no event handlers, no frames, forms
   or meta tags (a <meta http-equiv="refresh"> broke the PDF render), and nothing that loads
   from anywhere: images only as data: URIs (the logo placeholder is one), CSS without @import
   and with data: url()s only. Used to refuse a format that holds anything else (save,
   preview) and, on every render, as the last word on what reaches a browser or the PDF.

     sanitizeHtml(html, { placeholders: true }) -> { html, removed: ["<script>", ...] }
     sanitizeCss(css) -> { css, removed }

   `placeholders`: the input is a template, so an image src may also be a lone {{placeholder}}
   (its value is checked when the filled document is sanitized). */

/* Kept, with their allowed attributes */
// prettier-ignore
const TAGS = new Set([
  "abbr", "address", "article", "aside", "b", "big", "blockquote", "br", "caption", "center", "cite", "code",
  "col", "colgroup", "dd", "del", "dfn", "div", "dl", "dt", "em", "figcaption", "figure", "font", "footer",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "ol",
  "p", "pre", "q", "s", "samp", "section", "small", "span", "strike", "strong", "style", "sub", "sup", "table",
  "tbody", "td", "tfoot", "th", "thead", "time", "tr", "tt", "u", "ul", "var", "wbr"
]);

/* Removed with everything inside them */
// prettier-ignore
const DROPPED = new Set([
  "script", "iframe", "frame", "frameset", "object", "embed", "applet", "noscript", "noembed", "noframes",
  "template", "svg", "math", "canvas", "audio", "video", "picture", "source", "track", "map", "form", "button",
  "select", "textarea", "option", "datalist", "title", "xmp", "plaintext", "dialog", "portal", "slot"
]);

/* Dropped elements that have no end tag */
// prettier-ignore
const DROPPED_VOID = new Set([
  "source", "track", "embed", "frame"
]);

/* Elements whose content the browser does not parse as HTML: their end tag is searched as text */
// prettier-ignore
const RAW_TEXT = new Set([
  "script", "style", "textarea", "title", "xmp", "noscript", "noembed", "noframes", "iframe"
]);

// prettier-ignore
const VOID = new Set([
  "br", "col", "hr", "img", "wbr"
]);

// prettier-ignore
const ATTRIBUTES = new Set([
  "align", "alt", "border", "cellpadding", "cellspacing", "class", "color", "colspan", "dir", "face", "height",
  "id", "lang", "rowspan", "size", "span", "src", "style", "title", "valign", "width", "bgcolor", "datetime"
]);

const LONE_PLACEHOLDER = /^\{\{\s*[\w.]+\s*\}\}$/;
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|svg\+xml|bmp);/i;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/* What a browser reads in an attribute value: numeric and the common named entities decoded;
   any other named entity stays literal, because the value is written back fully escaped */
const decodeEntities = value =>
  value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (match, ref) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "�";
    }
    return ENTITIES[ref.toLowerCase()] ?? match;
  });

const escapeAttribute = value =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* ---------- CSS ---------- */

/* CSS escapes decoded and every backslash dropped, so the browser has nothing left to decode
   into "url(" or "@import"; comments removed */
const plainCss = css =>
  css
    .replace(/\/\*[\s\S]*?(\*\/|$)/g, "")
    .replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "�";
    })
    .replace(/\\\r?\n/g, "")
    .replace(/\\(.)/g, "$1")
    .replace(/\\/g, "");

export const sanitizeCss = css => {
  const removed = new Set();
  const note = what => {
    removed.add(what);
  };
  const clean = plainCss(String(css ?? ""))
    .replace(/@import\b[^;{}]*;?/gi, () => {
      note("@import");
      return "";
    })
    .replace(/url\(([^)]*)\)/gi, (match, target) => {
      if (/^\s*['"]?\s*data:/i.test(target)) return match;
      note(
        `url(${target
          .trim()
          .replace(/^['"]|['"]$/g, "")
          .slice(0, 60)})`
      );
      return "none";
    })
    .replace(/(^|[^\w-])((?:-webkit-)?image-set|image|src|element|expression)\s*\(/gi, (match, before, name) => {
      note(`${name.toLowerCase()}()`);
      return `${before}blocked-${name}(`;
    })
    .replace(/(behavior|-moz-binding)\s*:/gi, (match, name) => {
      note(name.toLowerCase());
      return `blocked-${name}:`;
    })
    .replace(/javascript\s*:/gi, () => {
      note("javascript:");
      return "blocked:";
    })
    /* The style element ends at the first "</style" whatever follows: never let CSS close it */
    .replace(/<\/?\s*style/gi, () => {
      note("</style>");
      return "";
    });
  return { css: clean, removed: [...removed] };
};

/* ---------- HTML ---------- */

const TAG = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/y;
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const cleanAttributes = (tag, source, { placeholders }, note) => {
  const kept = [];
  for (const match of source.matchAll(ATTRIBUTE)) {
    const name = match[1].toLowerCase();
    const raw = match[2] ?? match[3] ?? match[4] ?? "";
    if (!ATTRIBUTES.has(name)) {
      note(name.startsWith("on") ? `${name}=` : `the ${name} attribute`);
      continue;
    }
    let value = decodeEntities(raw);
    if (name === "src") {
      const target = Array.from(value)
        .filter(char => char.codePointAt(0) > 0x20 && !/\s/.test(char))
        .join("");
      if (tag !== "img" || !(DATA_IMAGE.test(target) || (placeholders && LONE_PLACEHOLDER.test(value.trim())))) {
        note(`an image from ${target.slice(0, 60) || "nowhere"}`);
        continue;
      }
      value = placeholders && LONE_PLACEHOLDER.test(value.trim()) ? value.trim() : target;
    } else if (name === "style") {
      const result = sanitizeCss(value);
      result.removed.forEach(note);
      value = result.css;
    }
    kept.push(` ${name}="${escapeAttribute(value)}"`);
  }
  return kept.join("");
};

export const sanitizeHtml = (html, { placeholders = false } = {}) => {
  const source = String(html ?? "");
  const removed = new Set();
  const note = what => {
    removed.add(what);
  };
  let out = "";
  let at = 0;
  /* Text up to the next tag: a "<" that starts no tag is written as text */
  const text = until => {
    out += source.slice(at, until).replace(/</g, "&lt;");
    at = until;
  };

  while (at < source.length) {
    const next = source.indexOf("<", at);
    if (next === -1) {
      text(source.length);
      break;
    }
    text(next);
    /* Comments, doctype, processing instructions, CDATA: dropped */
    if (source.startsWith("<!--", at)) {
      const end = source.indexOf("-->", at + 4);
      at = end === -1 ? source.length : end + 3;
      continue;
    }
    if (/^<[!?]/.test(source.slice(at, at + 2))) {
      const end = source.indexOf(">", at);
      at = end === -1 ? source.length : end + 1;
      continue;
    }
    TAG.lastIndex = at;
    const match = TAG.exec(source);
    if (!match) {
      out += "&lt;";
      at += 1;
      continue;
    }
    at = TAG.lastIndex;
    const closing = match[0][1] === "/";
    const name = match[1].toLowerCase();

    if (!closing && (DROPPED.has(name) || RAW_TEXT.has(name)) && name !== "style") {
      note(`<${name}>`);
      if (name === "plaintext") {
        at = source.length;
      } else if (!DROPPED_VOID.has(name) && !match[0].endsWith("/>")) {
        /* Everything up to the matching end tag goes (the first one: no nesting needed) */
        const end = new RegExp(`</${name}\\s*>`, "ig");
        end.lastIndex = at;
        const found = end.exec(source);
        at = found ? end.lastIndex : source.length;
      }
      continue;
    }
    if (closing && (DROPPED.has(name) || RAW_TEXT.has(name)) && name !== "style") continue;

    if (name === "style") {
      if (closing) continue;
      const end = /<\/style\s*>/gi;
      end.lastIndex = at;
      const found = end.exec(source);
      const body = source.slice(at, found ? found.index : source.length);
      at = found ? end.lastIndex : source.length;
      const result = sanitizeCss(body);
      result.removed.forEach(note);
      out += `<style>${result.css}</style>`;
      continue;
    }

    if (!TAGS.has(name)) {
      /* Unknown or not allowed (a, link, meta, base, input, html, body...): the tag goes, its content stays */
      if (!["html", "head", "body"].includes(name)) note(`<${name}>`);
      continue;
    }
    if (closing) {
      if (!VOID.has(name)) out += `</${name}>`;
      continue;
    }
    if (name === "img" && !/\bsrc\s*=/i.test(match[2])) {
      continue;
    }
    const attributes = cleanAttributes(name, match[2], { placeholders }, note);
    if (name === "img" && !/ src="/.test(attributes)) continue;
    out += `<${name}${attributes}>`;
  }
  return { html: out, removed: [...removed] };
};
