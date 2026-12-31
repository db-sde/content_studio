// Compares the wording of an automated blog with our own pages, and with the other automated blogs that aren't published
// yet. No AI model judges it: the knowledge base finds the sections that may be alike (sectionsToCompare in
// server/kb/search.js), and then the words they really share are counted. Our pages are about the same few things, so
// nearly every part of a blog means the same as some page of ours; what readers and Google mind is the same text twice.
//
// Tables are left out: the same fees and dates look the same everywhere.
import { checkInBackground } from './blogChecks.js';
import { linesOf } from './blogFactCheck.js';
import { textOf } from './blogSection.js';
import { sectionsToCompare } from '../kb/search.js';
import { findBlogsToCompare } from '../repositories/blogsRepo.js';
import { RUN, passagesIn, runsIn } from '../../src/utils/sameWords.js';
import { eachWord } from '../../src/utils/wholeWords.js';

const PHRASE = 6; // what's looked up: every RUN words have a whole phrase in them
const MOST_PHRASES = 5000; // about 15,000 words, far more than a blog has
const MAX_CHARS = 3200; // of a part, for its meaning: as long as the sections of our pages

// The blog's parts, cut at its main headings: [{ heading, faq, text }]. The first one has no heading, and the last is its FAQ.
function partsOf({ body, faq }) {
  const [start, ...rest] = String(body || '').replace(/<table>.*?<\/table>/gs, '').split('<h2>');
  const part = (heading, html) => ({ heading: textOf(heading), faq: false, text: linesOf({ body: html, faq: [] }).map(l => l.text).join('\n') });
  return [
    part('', start),
    ...rest.map(piece => part(...piece.split('</h2>'))),
    { heading: '', faq: true, text: faq.flatMap(q => [q.question, q.answer]).join('\n') }
  ].filter(p => eachWord(p.text).length >= RUN);
}

const withoutTables = (markdown) => markdown.split('\n').filter(line => !line.trimStart().startsWith('|')).join('\n').replace(/\]\([^)]*\)/g, ']');

function phrasesIn(text) {
  const words = eachWord(text);
  const phrases = [];
  for (let i = 0; i + PHRASE <= words.length; i += RUN - PHRASE + 1) phrases.push(text.slice(words[i].from, words[i + PHRASE - 1].to));
  return phrases;
}

// What a blog is compared with: [{ source, runs }], a page or another blog each.
async function textsToCompare(blog, parts) {
  const phrases = parts.flatMap((p, i) => phrasesIn(p.text).map(words => ({ part: i + 1, words }))).slice(0, MOST_PHRASES);
  const [sections, blogs] = await Promise.all([
    sectionsToCompare({ texts: parts.map(p => [blog.title || blog.topic, p.heading, p.text].filter(Boolean).join('\n\n').slice(0, MAX_CHARS)), phrases }),
    findBlogsToCompare(blog.id, phrases.map(p => p.words))
  ]);
  const pages = new Map();
  for (const { pageId, title, type, wpUrl, driveFileId, text } of sections) {
    const url = wpUrl || (driveFileId ? `https://docs.google.com/document/d/${driveFileId}/edit` : null);
    if (!pages.has(pageId)) pages.set(pageId, { source: { title, type, url }, runs: new Set() });
    for (const run of runsIn(eachWord(withoutTables(text)))) pages.get(pageId).runs.add(run);
  }
  return [
    ...pages.values(),
    ...blogs.map(other => ({ source: { title: other.name, type: 'unpublished', url: null }, runs: new Set(partsOf(other).flatMap(p => runsIn(eachWord(p.text)))) }))
  ];
}

const repeated = (passages) => passages.reduce((sum, p) => sum + p.words, 0);

// Returns { words, parts }, as it's stored and shown (src/blogs/ChecksTab.jsx). `words`: how many were compared. `parts`:
// the parts that repeat something, each with the one text it shares the most with:
//   [{ heading, faq, words, source: { title, type, url }, passages: [{ text, words }] }]
// `type` is a page's, or 'unpublished' for another automated blog.
export async function findOverlap({ blog }) {
  const parts = partsOf(blog);
  if (!parts.length) return { words: 0, parts: [] };
  const others = await textsToCompare(blog, parts);
  const compared = parts.map(({ heading, faq, text }) => {
    let most = { source: null, passages: [] };
    for (const { source, runs } of others) {
      const passages = passagesIn(text, runs);
      if (repeated(passages) > repeated(most.passages)) most = { source, passages };
    }
    return { heading, faq, words: eachWord(text).length, ...most };
  });
  return { words: compared.reduce((sum, p) => sum + p.words, 0), parts: compared.filter(p => p.passages.length) };
}

export const startOverlapCheck = (blog) => checkInBackground(blog, 'overlap', findOverlap);
