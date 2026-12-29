// A document's text, ready for the knowledge base. Pure, so it's unit-tested (tests/kbDocuments.test.js).

const PICTURE_DATA = /^\[[^\]]+\]:\s*<?data:.*$/;
// Content Studio's own field names, which writers put before a heading: "[fee_heading,fee_plans] MBA Fees".
const FIELD_NAMES = /^(?:\\?\[[a-z]+(?:\\?_[a-z]+)+(?:\s*,\s*[a-z]+(?:\\?_[a-z]+)*)*\\?\]\s*)+/;
const CONTENTS_LINE = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?\[[^\]]*\]\(#[^)]*\)\s*$/;

// Google's Markdown of a doc, without what only gets in the way of reading and searching it: pictures
// (which come along as megabytes of data), the table of contents, bold and field names in headings, link
// targets inside the doc, and backslashes before ordinary punctuation. Headings, lists and tables stay as they are.
export function cleanMarkdown(markdown) {
  return String(markdown ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter(line => !PICTURE_DATA.test(line) && !CONTENTS_LINE.test(line))
    .map(line => {
      let text = line
        .replace(/!\[[^\]]*\](?:\[[^\]]*\]|\([^)]*\))/g, '')
        .replace(/[\u00A0\u202F\u200B]/g, ch => (ch === '\u200B' ? '' : ' '));
      const heading = /^(#{1,6})\s+(.*)$/.exec(text);
      if (heading) {
        const words = heading[2].replace(/\s*\{#[^}]*\}\s*$/, '').replace(/\*\*|__/g, '').trim().replace(FIELD_NAMES, '');
        text = words ? `${heading[1]} ${words}` : '';
      }
      // "\#" at the start of a line and "\|" keep theirs: without it they'd become a heading or a table cell.
      return text.replace(/\\([^a-zA-Z0-9\s#|])/g, '$1')
        .replace(/\\#/g, (mark, at, all) => (all.slice(0, at).trim() ? '#' : mark)).trimEnd();
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------- cutting it up

// About how many tokens (what AI models count and charge by) a text is: 4 characters each in English.
export const tokensIn = (text) => Math.ceil(text.length / 4);
const MIN_TOKENS = 300;
const MAX_TOKENS = 800;

// The text under each heading as { headings, text }, where `headings` are the ones it's under, from the
// top down. A heading with nothing under it, not even another heading, says something itself ("Total
// fee: Rs 1,79,000"), so it's kept, with no text.
function underHeadings(markdown) {
  const pieces = [];
  let path = []; // by level, so there may be gaps
  let lines = [];
  let empty = false; // the last heading has nothing under it yet
  const finish = () => {
    const text = lines.join('\n').trim();
    if (text) {
      pieces.push({ headings: path.filter(Boolean), text });
      empty = false;
    }
    lines = [];
  };
  const keepEmptyHeading = () => { if (empty) pieces.push({ headings: path.filter(Boolean), text: '' }); };
  for (const line of markdown.split('\n')) {
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    if (!heading) { lines.push(line); continue; }
    finish();
    const level = heading[1].length;
    if (level <= path.length) keepEmptyHeading();
    path = path.slice(0, level - 1);
    path[level - 1] = heading[2];
    empty = true;
  }
  finish();
  keepEmptyHeading();
  return pieces;
}

// Joins neighbouring parts while they fit.
function pack(parts, joiner, max) {
  const packed = [];
  for (const part of parts) {
    const joined = packed.length ? `${packed.at(-1)}${joiner}${part}` : part;
    if (packed.length && tokensIn(joined) <= max) packed[packed.length - 1] = joined;
    else packed.push(part);
  }
  return packed;
}

// A paragraph, list or table that's too long: cut between rows (each part of a table keeps its column
// names), else between lines, else between sentences, else anywhere.
function cutBlock(block, max) {
  if (tokensIn(block) <= max) return [block];
  const lines = block.split('\n');
  if (lines.length > 3 && lines[0].startsWith('|') && /^\|[\s:|-]+$/.test(lines[1])) {
    const columns = lines.slice(0, 2).join('\n');
    const room = max - tokensIn(columns) - 1;
    if (room > max / 2) return pack(lines.slice(2).flatMap(row => cutBlock(row, room)), '\n', room).map(rows => `${columns}\n${rows}`);
  }
  if (lines.length > 1) return pack(lines.flatMap(line => cutBlock(line, max)), '\n', max);
  const sentences = block.split(/(?<=[.!?])\s+/);
  if (sentences.length > 1) return pack(sentences.flatMap(sentence => cutBlock(sentence, max)), ' ', max);
  return block.match(new RegExp(`.{1,${max * 4}}`, 'g'));
}

// Several pieces as one section: { heading, text }. `heading` has all their headings, the first with the
// ones above it. The text starts without its own heading, but shows where the next ones begin.
function joinPieces(pieces) {
  const headings = [];
  let text = '';
  let last = '';
  for (const piece of pieces) {
    const path = piece.headings.join(' > ');
    const own = piece.headings.at(-1);
    const isNew = own && path !== last;
    if (isNew) headings.push(headings.length ? own : path);
    if (!text) text = piece.text || own || '';
    else text += isNew ? `\n\n## ${own}\n${piece.text}`.trimEnd() : `\n\n${piece.text}`;
    last = path;
  }
  return { heading: headings.join(' | '), text };
}

// A cleaned document cut at its headings into sections of about 300 to 800 tokens: short neighbours
// share a section, long ones are cut between paragraphs. Returns [{ heading, text, tokenCount }].
export function cutIntoSections(markdown) {
  const pieces = underHeadings(markdown).flatMap(({ headings, text }) => (
    pack(text.split(/\n{2,}/).flatMap(block => cutBlock(block, MAX_TOKENS)), '\n\n', MAX_TOKENS).map(part => ({ headings, text: part }))
  ));
  const size = (group) => tokensIn(joinPieces(group).text);
  const groups = [];
  for (const piece of pieces) {
    const group = groups.at(-1);
    if (group && size(group) < MIN_TOKENS && size([...group, piece]) <= MAX_TOKENS) group.push(piece);
    else groups.push([piece]);
  }
  // What's left at the end is short more often than not.
  if (groups.length > 1 && size(groups.at(-1)) < MIN_TOKENS && size([...groups.at(-2), ...groups.at(-1)]) <= MAX_TOKENS) {
    groups.push(groups.splice(-2).flat());
  }
  return groups.map(group => {
    const { heading, text } = joinPieces(group);
    return { heading, text, tokenCount: tokensIn(text) };
  });
}
