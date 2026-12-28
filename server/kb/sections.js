// A document's text, ready for the knowledge base. Pure, so it's unit-tested (tests/kbDocuments.test.js).

const PICTURE_DATA = /^\[[^\]]+\]:\s*<?data:.*$/;
const CONTENTS_LINE = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?\[[^\]]*\]\(#[^)]*\)\s*$/;

// Google's Markdown of a doc, without what only gets in the way of reading and searching it: pictures
// (which come along as megabytes of data), the table of contents, bold in headings, link targets inside
// the doc, and backslashes before ordinary punctuation. Headings, lists and tables stay as they are.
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
        const words = heading[2].replace(/\s*\{#[^}]*\}\s*$/, '').replace(/\*\*|__/g, '').trim();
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
