// "Cloud &amp; DevOps" -> "Cloud & DevOps". The Micro App sends a document's plain text already
// encoded for HTML, and the import used to keep it as it came: "&amp;" showed in names, titles and
// lists - and a one-line subject list was split at the ";" inside it. Plain text is now decoded, and
// formatted text (where "&amp;" is right) loses only a second round of encoding ("&amp;amp;").
//
// "<" and ">" are never decoded: a decoded one could turn text into a tag on the page.

const NAMED = {
  amp: '&', quot: '"', apos: "'", nbsp: ' ',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…'
};
const ENTITY = new RegExp(`&(?:(${Object.keys(NAMED).join('|')})|#(\\d{1,6})|#x([0-9a-f]{1,5}));`, 'gi');
const TWICE_ENCODED = new RegExp(`&(?:amp|#0*38|#x0*26);(?=(?:${Object.keys(NAMED).join('|')}|lt|gt|#\\d{1,6}|#x[0-9a-f]{1,5});)`, 'gi');
const HAS_TAG = /<\/?[a-z][^>]*>/i;
// Text encoded more than three times over doesn't happen; the limit only stops a loop.
const MAX_ROUNDS = 3;

function untilStable(text, once) {
  let out = text;
  for (let i = 0; i < MAX_ROUNDS && out.includes('&'); i++) {
    const next = once(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

const decodeOnce = (text) => text.replace(ENTITY, (whole, name, dec, hex) => {
  if (name) return NAMED[name.toLowerCase()];
  const code = dec ? Number(dec) : parseInt(hex, 16);
  if (code === 160) return ' ';
  // Control characters, "<" and ">", and numbers that aren't characters stay as they are.
  if (code < 32 || code === 60 || code === 62 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return whole;
  return String.fromCodePoint(code);
});

// Formatted text: one encoding is right, a second is undone.
export const fixHtmlEntities = (html) => (typeof html === 'string'
  ? untilStable(html, s => s.replace(TWICE_ENCODED, '&'))
  : html);

// Plain text. A value that turns out to hold tags is treated as formatted.
export const decodeText = (text) => {
  if (typeof text !== 'string' || !text.includes('&')) return text;
  return HAS_TAG.test(text) ? fixHtmlEntities(text) : untilStable(text, decodeOnce);
};

// Every field of a draft, by its type. Returns the same object when there was nothing to fix.
export function repairEntities(formData, schema) {
  if (!formData || !schema) return formData;
  let out = formData;
  const set = (key, value) => { if (value !== formData[key]) out = { ...out, [key]: value }; };

  schema.sections.forEach(section => section.fields.forEach(field => {
    const value = formData[field.key];
    if (field.type === 'IMAGE') return; // an address, not text
    if (field.type === 'RICH_TEXT') return set(field.key, fixHtmlEntities(value));
    if (field.type !== 'REPEATER') return set(field.key, decodeText(value));
    if (!Array.isArray(value)) return;
    let changed = false;
    const rows = value.map(row => {
      if (!row || typeof row !== 'object') return row;
      let fixed = row;
      for (const [k, v] of Object.entries(row)) {
        const next = decodeText(v);
        if (next !== v) { fixed = { ...fixed, [k]: next }; changed = true; }
      }
      return fixed;
    });
    if (changed) set(field.key, rows);
  }));
  return out;
}
