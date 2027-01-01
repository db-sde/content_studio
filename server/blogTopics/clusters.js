// Groups keywords that one blog can answer: a primary keyword, and the ones that support it.
import { keywordKey } from './words.js';

// From here on two keywords are one topic.
const SAME_TOPIC = 0.55;
// A secondary keyword is nearly the same question, a tertiary one a part of it.
const SECONDARY = 0.75;
const MOST = { secondary: 3, tertiary: 4 };

// DataForSEO counts other wordings of a keyword as that one.
const coreOf = (row) => row.core || row.keyword;

// How a keyword supports `primary`, or null when it's another topic. Both are rows of withWords. `known`: see comparison in words.js.
function roleIn(primary, other, known) {
  if (known.apart(primary, other)) return null;
  if (keywordKey(primary.keyword) === keywordKey(other.keyword)) return 'secondary';
  const alike = known.overlap(primary, other);
  if (alike >= SECONDARY || coreOf(primary) === coreOf(other)) return 'secondary';
  return alike >= SAME_TOPIC ? 'tertiary' : null;
}

// The keywords that support `primary`, out of `rows` with the most searched ones first: [{ ...row, role }].
export function supporting(primary, rows, known) {
  const left = { ...MOST };
  const chosen = [];
  for (const row of rows) {
    if (row.keyword === primary.keyword) continue;
    const role = roleIn(primary, row, known);
    if (!role || !left[role]) continue;
    left[role] -= 1;
    chosen.push({ ...row, role });
  }
  return chosen.sort((a, b) => (a.role === b.role ? 0 : a.role === 'secondary' ? -1 : 1));
}

const mostSearched = (a, b) => (b.volume || 0) - (a.volume || 0) || a.keyword.length - b.keyword.length || (a.keyword < b.keyword ? -1 : 1);
// The most searched ones first, each with what its words say.
export const withWords = (rows, known) => rows.map(row => ({ ...row, ...known.read(row.keyword) })).sort(mostSearched);

// `rows`: [{ keyword, volume, core, ... }]. Returns the topics in them, [{ primary, others }], the most searched ones first. Every
// keyword is in one topic at most: the one whose primary keyword is searched the most.
export function clustersOf(rows, known) {
  const all = withWords(rows, known).filter(row => row.words.length);
  // Only rows that share a word can be one topic. Without this it would be every row against every other one.
  const having = new Map();
  all.forEach((row, i) => row.words.forEach((word) => { if (!having.has(word)) having.set(word, []); having.get(word).push(i); }));
  const byCore = new Map();
  all.forEach((row, i) => { if (!byCore.has(coreOf(row))) byCore.set(coreOf(row), []); byCore.get(coreOf(row)).push(i); });
  const taken = new Set();
  const clusters = [];
  all.forEach((primary, i) => {
    if (taken.has(i)) return;
    taken.add(i);
    // Two keywords that are half alike share at least one of the heavier words.
    const telling = [...primary.words].sort((a, b) => known.weightOf(b) - known.weightOf(a));
    const near = new Set([...telling.slice(0, Math.max(1, Math.ceil(telling.length / 2))).flatMap(word => having.get(word)), ...byCore.get(coreOf(primary))]);
    const others = [];
    for (const j of [...near].sort((a, b) => a - b)) {
      if (taken.has(j) || !roleIn(primary, all[j], known)) continue;
      taken.add(j);
      others.push(all[j]);
    }
    clusters.push({ primary, others });
  });
  return clusters;
}
