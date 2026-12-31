// What a person changed in the wording of a blog that Content Studio wrote (server/blogStyle/collect.js): every passage they
// put in other words, before and after. A sentence that was only added, removed or moved says nothing about how to
// write, and neither does a table. Pure, so it's unit-tested (tests/blogStyle.test.js).
import { figuresWithUnits, withoutFigures } from '../kb/factValues.js';
import { decoded } from '../utils/blogHtml.js';
import { eachWord } from '../../src/utils/wholeWords.js';

// ---------------------------------------------------------------- a text as sentences

const SENTENCES = new Intl.Segmenter('en', { granularity: 'sentence' });
const wordsIn = (text) => eachWord(text).map(w => w.word);

// { text, locked, words, key }. `locked`: the protected facts and keywords in it. `key`: the same for two sentences that read
// the same; Google Docs makes round quotation marks of straight ones.
const sentence = (text, locked = []) => ({ text, locked, words: wordsIn(text), key: text.replace(/[‘’]/g, '\'').replace(/[“”]/g, '"') });

// The sentences of one paragraph, heading or list item. `parts`: where its protected parts are, [{ from, to }].
function sentencesOf(text, parts = []) {
  return [...SENTENCES.segment(text)].map(({ segment, index }) => {
    const end = index + segment.length;
    const locked = parts.filter(p => p.from < end && p.to > index).map(p => text.slice(Math.max(p.from, index), Math.min(p.to, end)).trim());
    return sentence(segment.trim(), locked.filter(Boolean));
  }).filter(s => s.words.length);
}

const lineOf = (tag, text, parts) => {
  const sentences = sentencesOf(text, parts);
  return { tag, sentences, words: sentences.flatMap(s => s.words) };
};

// The lines of a blog's body, without its tables: [{ tag, sentences, words }], `tag` being 'h2', 'h3' or 'p'.
function linesOf(html) {
  const lines = [];
  let tag = 'p';
  let text = '';
  let parts = [];
  let open = []; // the <span>s we're in
  const endLine = () => {
    const line = lineOf(tag, text, parts);
    if (line.words.length) lines.push(line);
    [text, parts, open] = ['', [], []];
  };
  for (const piece of html.replace(/<table>[\s\S]*?<\/table>/g, '</p>').split(/(<[^>]+>)/)) {
    const [, end, name] = /^<(\/?)(\w+)/.exec(piece) || [];
    if (name === 'span') {
      if (!end) open.push(text.length);
      else if (open.length) {
        const from = open.pop();
        if (!open.length) parts.push({ from, to: text.length }); // one inside another is the same part
      }
    } else if (['p', 'h2', 'h3', 'ul', 'ol', 'li'].includes(name)) {
      endLine();
      tag = !end && name.startsWith('h') ? name : 'p';
    } else {
      const words = (name === 'br' ? ' ' : name ? '' : decoded(piece)).replace(/\s+/g, ' ');
      text += !text || text.endsWith(' ') ? words.trimStart() : words;
    }
  }
  endLine();
  return lines;
}

// A body cut at its main headings: [{ heading, lines, words }]. `heading` is null for what's before the first one.
function sectionsOf(html) {
  const sections = [{ heading: null, lines: [] }];
  for (const line of linesOf(html)) {
    if (line.tag === 'h2') sections.push({ heading: line, lines: [] });
    else sections.at(-1).lines.push(line);
  }
  return sections.map(section => ({ ...section, words: section.lines.flatMap(line => line.words) }));
}

const faqLines = (faq) => faq.flatMap(({ question, answer }) => [
  lineOf('h3', question.trim()), ...answer.split(/\n+/).map(line => lineOf('p', line.replace(/\s+/g, ' ').trim()))
]).filter(line => line.words.length);

// ---------------------------------------------------------------- the same place in both

const wordsOf = (items) => items.flatMap(item => item.words);

// How many of their words two texts share: 0 for none, 1 for all.
function likeness(a, b) {
  if (!a.length || !b.length) return 0;
  const left = new Map();
  for (const word of a) left.set(word, (left.get(word) || 0) + 1);
  let shared = 0;
  for (const word of b) {
    const n = left.get(word) || 0;
    if (n) { shared++; left.set(word, n - 1); }
  }
  return (2 * shared) / (a.length + b.length);
}

// Puts two lists next to each other, in order, so that as much as possible of the wording matches: [{ a, b, matched }]. Two items
// may have become one, and one may have become two. What has no counterpart that's at least `least` alike comes in between, with
// `matched` false: what's there on either side, at the same place.
const STEPS = [[1, 1], [1, 2], [2, 1]];
function sideBySide(a, b, { least, fits = () => true }) {
  const best = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  const step = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(null));
  for (let i = a.length; i >= 0; i--) {
    for (let j = b.length; j >= 0; j--) {
      const consider = (score, move) => { if (score > best[i][j] || !step[i][j]) { best[i][j] = score; step[i][j] = move; } };
      if (i < a.length) consider(best[i + 1][j], [1, 0]);
      if (j < b.length) consider(best[i][j + 1], [0, 1]);
      for (const [x, y] of STEPS) {
        if (i + x > a.length || j + y > b.length) continue;
        const [from, to] = [a.slice(i, i + x), b.slice(j, j + y)];
        const alike = fits(from, to) ? likeness(wordsOf(from), wordsOf(to)) : 0;
        if (alike >= least) consider(best[i + x][j + y] + alike, [x, y]);
      }
    }
  }
  const rows = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    const [x, y] = step[i][j];
    const matched = x > 0 && y > 0;
    if (matched || !rows.length || rows.at(-1).matched) rows.push({ a: [], b: [], matched });
    rows.at(-1).a.push(...a.slice(i, i + x));
    rows.at(-1).b.push(...b.slice(j, j + y));
    i += x;
    j += y;
  }
  return rows;
}

const SENTENCE = 0.5;
const LINE = 0.35;
const keyOf = (sentences) => sentences.map(s => s.key).join(' ');
const sentencesIn = (lines) => lines.flatMap(line => line.sentences);

// The passages of `a` that read differently in `b`: [{ before, after }], each a list of sentences. `byClaude` and `kept`: every
// sentence that Claude wrote, and every one that's in the blog now. What was only moved is in both, and is no change.
function rewrittenIn(a, b, { byClaude, kept }) {
  return sideBySide(a, b, { least: SENTENCE }).flatMap((row) => {
    if (row.matched) return keyOf(row.a) === keyOf(row.b) ? [] : [{ before: row.a, after: row.b }];
    const [before, after] = [row.a.filter(s => !kept.has(s.key)), row.b.filter(s => !byClaude.has(s.key))];
    return before.length && after.length ? [{ before, after }] : [];
  });
}

const sameKind = (from, to) => {
  const isText = (line) => line.tag === 'p';
  return (from.length === to.length && from[0].tag === to[0].tag) || [...from, ...to].every(isText);
};
function rewrittenLines(a, b, known) {
  const isIn = (line, sentences) => line.sentences.every(s => sentences.has(s.key));
  return sideBySide(a, b, { least: LINE, fits: sameKind }).flatMap((row) => {
    if (row.matched) return rewrittenIn(sentencesIn(row.a), sentencesIn(row.b), known);
    // Between the same neighbours, as many lines of the same kind: these were written anew.
    const [before, after] = [row.a.filter(line => !isIn(line, known.kept)), row.b.filter(line => !isIn(line, known.byClaude))];
    if (before.length !== after.length || before.some((line, i) => line.tag !== after[i].tag)) return [];
    return before.flatMap((line, i) => rewrittenIn(line.sentences, after[i].sentences, known));
  });
}

// ---------------------------------------------------------------- facts aren't style

// This many other words may differ, too: a fee per year instead of a total one is written with other words around it.
const WORDS_AROUND = 4;

const countOf = (words) => words.reduce((counts, word) => counts.set(word, (counts.get(word) || 0) + 1), new Map());
function wordsThatDiffer(a, b) {
  const [inA, inB] = [countOf(a), countOf(b)];
  return [...new Set([...a, ...b])].reduce((sum, word) => sum + Math.abs((inA.get(word) || 0) - (inB.get(word) || 0)), 0);
}

// Whether a passage changed only in a figure, or in a protected fact or keyword. The same amount written in another way
// ("1.96 lakh") is no other figure.
function onlyFacts(before, after) {
  const [a, b] = [before, after].map(sentences => ({ text: sentences.map(s => s.text).join(' '), locked: sentences.flatMap(s => s.locked) }));
  const figures = ({ text }) => figuresWithUnits(text).map(f => f.means).sort().join(' ');
  const gone = a.locked.filter(part => !b.text.includes(part));
  const come = b.locked.filter(part => !a.text.includes(part));
  if (figures(a) === figures(b) && !gone.length && !come.length) return false;
  const otherWords = ({ text }, parts) => wordsIn(withoutFigures(parts.reduce((left, part) => left.replace(part, ' '), text)));
  return wordsThatDiffer(otherWords(a, gone), otherWords(b, come)) <= WORDS_AROUND + wordsIn([...gone, ...come].join(' ')).length;
}

// ---------------------------------------------------------------- the blog

const SECTION = 0.3;

// The text a section was made of: the draft's section, or what Claude wrote when someone had it write that section again.
// Null for a new one.
function originalOf(section, drafted, rewritten) {
  let best = { alike: 0, text: null };
  for (const text of [...drafted, ...rewritten]) {
    const alike = likeness(text.words, section.words);
    if (alike > best.alike) best = { alike, text };
  }
  if (best.alike >= SECTION) return best.text;
  const name = (s) => (s.heading ? keyOf(s.heading.sentences) : '');
  return drafted.find(s => name(s) === name(section)) || null;
}

// `draft`: what Content Studio wrote, { body, faq }. `rewrites`: the HTML of the sections that Claude wrote again since. `blog`:
// the text a person made of it. Returns [{ part, before, after, onlyFacts }] in the order of the blog: `part` is 'body' or
// 'faq', and `onlyFacts` says that it's a corrected fact and not another wording.
export function editsIn({ draft, rewrites = [], blog }) {
  const drafted = sectionsOf(draft.body);
  const rewritten = rewrites.flatMap(sectionsOf).filter(section => section.words.length);
  const sections = sectionsOf(blog.body);
  const [faqBefore, faqNow] = [faqLines(draft.faq), faqLines(blog.faq)];
  const everySentence = (parts, faq) => new Set(sentencesIn([...parts.flatMap(s => (s.heading ? [s.heading, ...s.lines] : s.lines)), ...faq]).map(s => s.key));
  const byClaude = everySentence([...drafted, ...rewritten], faqBefore);
  const known = { byClaude, kept: everySentence(sections, faqNow) };

  const inBody = sections.flatMap((section) => {
    const original = originalOf(section, drafted, rewritten);
    if (!original) return [];
    const headings = original.heading && section.heading ? rewrittenLines([original.heading], [section.heading], known) : [];
    return [...headings, ...rewrittenLines(original.lines, section.lines, known)];
  });
  const edits = [
    ...inBody.map(edit => ({ part: 'body', ...edit })),
    ...rewrittenLines(faqBefore, faqNow, known).map(edit => ({ part: 'faq', ...edit }))
  ];
  const seen = new Set();
  return edits.filter(({ after }) => !after.every(s => byClaude.has(s.key))).map(({ part, before, after }) => ({
    part, before: before.map(s => s.text).join(' '), after: after.map(s => s.text).join(' '), onlyFacts: onlyFacts(before, after)
  })).filter(({ before, after }) => {
    const both = JSON.stringify([before, after]);
    return !seen.has(both) && seen.add(both);
  });
}
