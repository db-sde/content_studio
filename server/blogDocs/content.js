// A blog as a Google Doc, and a Google Doc as a blog.
//
// The Doc has the title, the text, the questions and the SEO details, each part under a "Heading 1" of its own; the
// text's own headings are "Heading 2" and "Heading 3".
import crypto from 'node:crypto';
import { cleanBlogHtml } from '../utils/blogHtml.js';

const FAQ = 'Frequently asked questions';
const SEO = 'SEO details';
const SEO_ROWS = [['SEO title', 'seo_title'], ['Meta description', 'meta_description'], ['Web address (slug)', 'slug'], ['Summary', 'summary']];

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
const hashOf = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const tagsAndText = (html) => html.split(/(<[^>]+>)/).filter(Boolean);

// ---------------------------------------------------------------- blog -> Doc

const TABLE = '<table border="1" cellpadding="6" style="border-collapse:collapse">';

// The text in the HTML Google makes the same Doc of: an item's lines without paragraphs, header cells in bold.
// Protected parts aren't marked in the Doc. Outside a list, Google makes a paragraph of its own of what comes
// after a <br>.
function bodyForGoogle(body) {
  const inside = []; // the list items and cells we're in
  let html = '';
  for (const piece of tagsAndText(body)) {
    const [, end, tag] = /^<(\/?)(\w+)/.exec(piece) || [];
    const box = inside.at(-1);
    if (!tag) html += box?.tag === 'th' && piece.trim() ? `<strong>${piece}</strong>` : piece;
    else if (tag === 'span') continue;
    else if (tag === 'table') html += end ? piece : TABLE;
    else if (['li', 'td', 'th'].includes(tag)) {
      if (end) inside.pop();
      else inside.push({ tag, lines: 0 });
      html += piece.replace(/th/, 'td');
    } else if (tag === 'p' && box?.tag === 'li') {
      if (!end && box.lines++) html += '<br>';
    } else html += piece;
  }
  return html;
}

const paragraphs = (text) => text.split(/\n{2,}/).map(part => `<p>${escape(part).replace(/\n/g, '<br>')}</p>`).join('');

export const docNameOf = (blog) => blog.title || blog.topic;

export function docHtmlOf(blog) {
  const faq = blog.faq.map(({ question, answer }) => `<h3>${escape(question)}</h3>${paragraphs(answer)}`).join('');
  const seo = SEO_ROWS.map(([name, field]) => `<tr><td><p><strong>${name}</strong></p></td><td>${paragraphs(blog[field])}</td></tr>`).join('');
  return [
    '<html><head><meta charset="utf-8"></head><body style="font-family:Arial">',
    `<h1>${escape(docNameOf(blog))}</h1>`, bodyForGoogle(blog.body),
    faq && `<h1>${FAQ}</h1>${faq}`,
    `<h1>${SEO}</h1>${TABLE}<tbody>${seo}</tbody></table>`,
    '</body></html>'
  ].join('');
}

// Tells whether what a blog puts in its Doc has changed.
export const sentHashOf = (blog) => hashOf(docNameOf(blog), docHtmlOf(blog));

// ---------------------------------------------------------------- Doc -> blog

// Docs marks a new line inside a paragraph with a "vertical tab" (11), and ends every paragraph with a line feed.
const readable = (text) => Array.from(text, char => {
  const code = char.codePointAt(0);
  if (code === 11) return '\n';
  if (code === 9) return ' ';
  return code < 32 || code === 0xe907 ? '' : char; // e907: something Docs can't show as text
}).join('');

// The pieces of a paragraph that look the same: { text, bold, italic, link }.
function piecesOf(paragraph, doc) {
  const pieces = [];
  for (const { textRun, richLink, person, inlineObjectElement, footnoteReference } of paragraph.elements || []) {
    if (textRun) {
      const { bold, italic, link } = textRun.textStyle || {};
      pieces.push({ text: readable(textRun.content || ''), bold: !!bold, italic: !!italic, link: link?.url || '' });
    } else if (richLink) {
      const { title, uri } = richLink.richLinkProperties || {};
      pieces.push({ text: title || uri || '', link: uri || '' });
    } else if (person) {
      pieces.push({ text: person.personProperties?.name || person.personProperties?.email || '' });
    } else if (inlineObjectElement) {
      doc.pictures += 1;
    } else if (footnoteReference) {
      // A blog has no footnotes: their text goes on in brackets.
      const note = oneLine(plainText(blocksOf(doc.footnotes[footnoteReference.footnoteId]?.content, doc)));
      if (note) pieces.push({ text: ` (${note})` });
    }
  }
  doc.pictures += paragraph.positionedObjectIds?.length || 0;
  return pieces.filter(p => p.text);
}

function piecesHtml(pieces, { noBold = false } = {}) {
  const styled = ({ text, bold, italic }) => {
    let html = escape(text).replace(/\n/g, '<br>');
    if (!text.trim()) return html;
    if (italic) html = `<em>${html}</em>`;
    return bold && !noBold ? `<strong>${html}</strong>` : html;
  };
  let html = '';
  for (let i = 0; i < pieces.length;) {
    const { link } = pieces[i];
    let words = styled(pieces[i++]);
    while (link && pieces[i]?.link === link) words += styled(pieces[i++]);
    html += link ? `<a href="${escape(link)}">${words}</a>` : words;
  }
  return html.replace(/<\/em><\/strong><strong><em>|<\/strong><strong>|<\/em><em>/g, '').replace(/(<br>|\s)+$/, '').trim();
}

const levelOf = (style) => (style === 'TITLE' ? 1 : Number(/^HEADING_(\d)$/.exec(style || '')?.[1] || 0));

// What's in a Doc or in a cell, one after the other: { type: heading | paragraph | item | table, … }, without the
// empty paragraphs.
function blocksOf(content, doc) {
  const blocks = [];
  for (const { paragraph, table } of content || []) {
    if (table) blocks.push({ type: 'table', ...readTable(table, doc) });
    if (!paragraph) continue;
    const pieces = piecesOf(paragraph, doc);
    const text = pieces.map(p => p.text).join('').trim();
    if (!text) continue;
    const block = { type: 'paragraph', pieces, text, allBold: pieces.every(p => p.bold || !p.text.trim()) };
    const level = levelOf(paragraph.paragraphStyle?.namedStyleType);
    if (level) Object.assign(block, { type: 'heading', level });
    else if (paragraph.bullet) {
      const { listId, nestingLevel: depth = 0 } = paragraph.bullet;
      const kind = doc.lists[listId]?.listProperties?.nestingLevels?.[depth] || {};
      const numbered = /DECIMAL|ALPHA|ROMAN/.test(kind.glyphType || '');
      Object.assign(block, { type: 'item', listId, depth, tag: numbered ? 'ol' : 'ul', first: kind.startNumber || 1 });
    }
    blocks.push(block);
  }
  return blocks;
}

// { rows: [[{ blocks, rowSpan, columnSpan }]], hasHeader }. A row either has a cell for every column, also for those a
// merged cell covers, or leaves those out: then its number of cells says so.
function readTable({ tableRows = [], columns }, doc) {
  const covered = new Set();
  const rows = tableRows.map(({ tableCells = [] }, r) => tableCells.map(({ content, tableCellStyle }, c) => {
    const { rowSpan = 1, columnSpan = 1 } = tableCellStyle || {};
    if (tableCells.length === columns) {
      if (covered.has(`${r},${c}`)) return null;
      for (let i = r; i < r + rowSpan; i++) for (let j = c; j < c + columnSpan; j++) covered.add(`${i},${j}`);
    }
    return { blocks: blocksOf(content, doc), rowSpan, columnSpan };
  }).filter(Boolean));
  const top = (rows[0] || []).flatMap(cell => cell.blocks);
  return { rows, hasHeader: rows.length > 1 && top.length > 0 && top.every(block => block.allBold) };
}

function tableHtml({ rows, hasHeader }, doc) {
  const span = (name, n) => (n > 1 ? ` ${name}="${n}"` : '');
  const cellHtml = ({ blocks, rowSpan, columnSpan }, tag) => {
    // Cells have no headings.
    const plain = blocks.map(block => (block.type === 'heading' ? { ...block, type: 'paragraph' } : block));
    return `<${tag}${span('colspan', columnSpan)}${span('rowspan', rowSpan)}>${blocksHtml(plain, doc, { noBold: tag === 'th' }) || '<p></p>'}</${tag}>`;
  };
  return `<table><tbody>${rows.map((cells, r) => `<tr>${cells.map(cell => cellHtml(cell, hasHeader && r === 0 ? 'th' : 'td')).join('')}</tr>`).join('')}</tbody></table>`;
}

// List items that follow each other, as lists inside lists.
function listHtml(items, doc, options) {
  const open = [];
  let html = '';
  const close = () => { html += `</li></${open.pop().tag}>`; };
  for (const { listId, tag, first, pieces, depth: wanted } of items) {
    const depth = Math.min(wanted, open.length); // a level can't be skipped
    while (open.length > depth + 1) close();
    if (open.length === depth + 1) {
      if (open[depth].tag === tag && (depth > 0 || open[0].listId === listId)) html += '</li>';
      else close();
    }
    // A numbered list that goes on after other text goes on counting.
    const before = depth ? 0 : doc.counted.get(listId) || 0;
    if (open.length === depth) {
      const start = first + before;
      html += tag === 'ol' && start > 1 ? `<ol start="${start}">` : `<${tag}>`;
      open.push({ tag, listId });
    }
    if (!depth) doc.counted.set(listId, before + 1);
    html += `<li><p>${piecesHtml(pieces, options)}</p>`;
  }
  while (open.length) close();
  return html;
}

function blocksHtml(blocks, doc, options) {
  let html = '';
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type === 'table') html += tableHtml(block, doc);
    else if (block.type === 'heading') {
      const tag = block.level > 2 ? 'h3' : 'h2';
      html += `<${tag}>${piecesHtml(block.pieces, { noBold: true })}</${tag}>`;
    } else if (block.type === 'item') {
      let end = i + 1;
      while (blocks[end]?.type === 'item') end++;
      html += listHtml(blocks.slice(i, end), doc, options);
      i = end - 1;
    } else html += `<p>${piecesHtml(block.pieces, options)}</p>`;
  }
  return html;
}

// Blocks as words only: paragraphs with an empty line between them, items below each other.
function plainText(blocks) {
  const textOf = (block) => {
    if (block.type === 'table') return block.rows.map(cells => cells.map(cell => plainText(cell.blocks)).join(' | ')).join('\n');
    return block.type === 'item' ? `- ${block.text}` : block.text;
  };
  return blocks.reduce((text, block, i) => text + (i ? (block.type === 'item' && blocks[i - 1].type === 'item' ? '\n' : '\n\n') : '') + textOf(block), '');
}

function readFaq(blocks) {
  const faq = [];
  for (const block of blocks) {
    if (block.type === 'heading') faq.push({ question: oneLine(block.text), blocks: [] });
    else {
      if (!faq.length) faq.push({ question: '', blocks: [] });
      faq.at(-1).blocks.push(block);
    }
  }
  return faq.map(({ question, blocks: answer }) => ({ question, answer: plainText(answer) }));
}

const seoFieldOf = (cell) => {
  const name = cell && oneLine(plainText(cell.blocks)).replace(/ ?:$/, '').toLowerCase();
  return SEO_ROWS.find(([label]) => label.toLowerCase() === name)?.[1];
};
// A table in the text may well have a row called "Summary"; not two of these.
const isSeoTable = ({ type, rows }) => type === 'table' && rows.filter(([name]) => seoFieldOf(name)).length > 1;

// `rest`: the rows that people added.
function readSeo({ rows }) {
  const values = {};
  const rest = [];
  const hasText = (cell) => !!plainText(cell.blocks);
  for (const cells of rows) {
    const [name, value, ...more] = cells;
    const field = seoFieldOf(name);
    if (field && value && !(field in values) && !more.some(hasText)) values[field] = plainText(value.blocks);
    else if (cells.some(hasText)) rest.push(cells);
  }
  return { values, rest };
}

// A Doc from Google (googleDocs.readDoc) as a blog's fields, and how many pictures it has: Content Studio can't keep
// those. A title or SEO details that were taken out of the Doc aren't in the answer; the rest of what a person
// wrote always is, wherever in the Doc they put it.
export function readDocContent({ body, lists = {}, footnotes = {} }) {
  const doc = { lists, footnotes, pictures: 0, counted: new Map() };
  const parts = { text: [], faq: [] };
  const fields = {};
  let part = 'text';
  blocksOf(body?.content, doc).forEach((block, i) => {
    if (block.type === 'heading' && block.level === 1) {
      const name = oneLine(block.text).toLowerCase();
      if (name === FAQ.toLowerCase()) { part = 'faq'; return; }
      part = 'text';
      if (name === SEO.toLowerCase()) return;
      if (i === 0) { fields.title = oneLine(block.text); return; }
    }
    if (isSeoTable(block)) {
      const { values, rest } = readSeo(block);
      Object.assign(fields, values);
      if (rest.length) parts.text.push({ type: 'table', rows: rest, hasHeader: false });
    } else parts[part].push(block);
  });
  return { ...fields, body: cleanBlogHtml(blocksHtml(parts.text, doc)), faq: readFaq(parts.faq), pictures: doc.pictures };
}

// Tells whether what we'd read from a Doc has changed. Colours, comments and suggestions make no difference.
export const contentHashOf = (content) => hashOf(content);

// ---------------------------------------------------------------- protected parts

// Where a text is in a piece of HTML, as whole words and whole figures: "10,000" isn't in "1,10,000".
function placesOf(html, text) {
  const places = [];
  let at = 0;
  for (const piece of tagsAndText(html)) {
    for (let i = piece.startsWith('<') ? -1 : piece.indexOf(text); i !== -1; i = piece.indexOf(text, i + text.length)) {
      const isWhole = !/([\p{L}\p{N}]|\d[.,])$/u.test(piece.slice(0, i)) && !/^([\p{L}\p{N}\p{M}]|[.,]\d)/u.test(piece.slice(i + text.length));
      if (isWhole) places.push(at + i);
    }
    at += piece.length;
  }
  return places;
}

// Protects in a text from Drive what was protected in the text it replaces (`old`), where it's still there word for
// word. When a text is there more than once, it's the first, second… one again.
export function protectAgain(old, body) {
  const spans = [];
  let plain = '';
  let open = null;
  for (const piece of tagsAndText(old)) {
    if (piece.startsWith('<span')) open = { kind: /data-locked="(\w+)"/.exec(piece)?.[1], from: plain.length };
    else if (piece !== '</span>') plain += piece;
    else if (open) {
      if (open.kind) spans.push({ ...open, to: plain.length });
      open = null;
    }
  }

  const found = [];
  for (const { kind, from, to } of spans) {
    const text = plain.slice(from, to).replace(/<[^>]+>/g, '');
    if (!text.trim()) continue;
    const which = placesOf(plain, text).findIndex(place => place >= from && place < to);
    const place = which === -1 ? undefined : placesOf(body, text)[which];
    if (place !== undefined) found.push({ kind, from: place, to: place + text.length });
  }

  found.sort((a, b) => a.from - b.from);
  let html = '';
  let done = 0;
  for (const { kind, from, to } of found) {
    if (from < done) continue; // inside the one before
    html += `${body.slice(done, from)}<span data-locked="${kind}">${body.slice(from, to)}</span>`;
    done = to;
  }
  return html + body.slice(done);
}
