import { needsLook } from '../config/blogs.js';
import { linesIn, oneLine, overlap, placesIn } from './textPlaces.js';

// Finds what the fact check said (server/ai/blogFactCheck.js) in the blog as it is now: the person goes on writing after
// a check, and what they changed or took out needs no look any more.

// "INR 500" isn't in "INR 5000", nor "2 years" in "12 years".
function pattern(words) {
  const escaped = words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  return new RegExp(`${/^\d/.test(words) ? '(?<!\\d[.,]?)' : ''}${escaped}${/\d$/.test(words) ? '(?![.,]?\\d)' : ''}`, 'g');
}

// An amount is still the same claim when the words around it were changed; "2 years" may be about something else.
const isAmount = (figure) => (figure.match(/\d/g) || []).length >= 4;
const waysToFind = ({ words, figure }) => (isAmount(figure) ? [words, figure] : [words]).map(pattern);

// Where a table's row has a claim whose words run over several of its cells ("Any degree | 10+2 level"), as a list of one
// place: the cell with the figure, or the first one with a part of it.
function placeInRow(line, { words, figure }) {
  if (!words.includes('|') || line.text.search(pattern(words)) === -1) return [];
  return figure.split('|').map(oneLine).filter(Boolean).flatMap(part => placesIn(line, pattern(part))).slice(0, 1);
}

// Where the text has each claim: Map of claim -> { from, to }. Its own line comes first. When that was changed, it's any
// other place with its words that isn't a claim of its own.
function placesOf(claims, doc) {
  const lines = linesIn(doc);
  const places = new Map();
  for (const claim of claims) {
    const line = lines.find(l => l.text === claim.line);
    const at = line && [...placeInRow(line, claim), ...[claim.words, claim.figure].flatMap(words => placesIn(line, pattern(words)))][0];
    if (at) places.set(claim, at);
  }
  const taken = [...places.values()];
  const isFree = (at) => !taken.some(other => overlap(at, other));
  for (const claim of claims.filter(c => !places.has(c))) {
    const at = [...lines.flatMap(line => placeInRow(line, claim)), ...waysToFind(claim).flatMap(sought => lines.flatMap(line => placesIn(line, sought)))].find(isFree);
    if (at) places.set(claim, at);
  }
  return places;
}

// The claims that are still in the blog, those for a person to look at first: each with `look`, and with `at` where it is
// in the text (none for one in the title, the FAQ or the SEO details).
export function claimsNow(claims, doc, fields) {
  const places = placesOf(claims.filter(c => c.part === 'body'), doc);
  const textsOf = (part) => (part === 'faq' ? fields.faq.flatMap(q => [q.question, q.answer]) : [fields[part]]).map(oneLine);
  const now = claims.filter(c => (c.part === 'body' ? places.has(c) : waysToFind(c).some(sought => textsOf(c.part).some(text => text.search(sought) !== -1))))
    .map(c => ({ ...c, look: needsLook(c), ...(places.has(c) ? { at: places.get(c) } : {}) }));
  return [...now.filter(c => c.look), ...now.filter(c => !c.look)];
}
