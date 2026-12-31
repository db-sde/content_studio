import { ONE_IN, firstMonthEnds } from '../config/blogs.js';
import { passagesLeft, wordsOf } from './textPlaces.js';

// What Copyscape found on other websites (server/ai/blogCopies.js), in the blog as it is now. A search is paid for, so what
// a person has rewritten since then goes from the result without a new one.

// The Admin's choices, in words.
export const RULE_NAMES = {
  first_month: `Every draft for the first 30 days, then 1 in ${ONE_IN} if none was above the limit`,
  every: 'Every draft',
  one_in_five: `1 in ${ONE_IN} drafts`
};

const day = (date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

// What that comes down to now (copyscapeStatus in server/ai/blogCopies.js).
export function ruleLine({ rule, often, firstAt, over }, now = new Date()) {
  if (rule !== 'first_month') return `${RULE_NAMES[rule].replace('Every', 'every')}.`;
  if (!firstAt) return `every draft for the first 30 days, counted from the first check, then 1 in ${ONE_IN} if none is above the limit.`;
  const end = firstMonthEnds(firstAt);
  if (often === 'one_in_five') return `1 in ${ONE_IN} drafts, because none was above the limit in the first 30 days.`;
  return over || now >= end ? 'every draft, because one was above the limit.' : `every draft until ${day(end)}, then 1 in ${ONE_IN} if none is above the limit.`;
}

const count = (passages) => passages.reduce((sum, p) => sum + p.words, 0);

// { percent, look, matches }: how much of the text is still a copy, whether that's over the `limit`, and the websites that
// have some of what's left, each with `percent` and `at`, the place of the longest passage. When Copyscape didn't say which
// words are the same, its own figure stays.
export function copiesNow({ percent, passages, matches }, doc, limit) {
  const words = wordsOf(doc);
  const stillThere = (found) => {
    const left = passagesLeft(found.passages, words).sort((a, b) => b.words - a.words);
    const share = found.passages.length ? count(left) / count(found.passages) : 1;
    return { percent: Math.round(found.percent * Math.min(1, share)), passages: left, at: left[0]?.at };
  };
  const now = stillThere({ percent, passages }).percent;
  return {
    percent: now, look: now > limit,
    matches: matches.map(match => ({ ...match, ...stillThere(match), known: match.passages.length > 0 })).filter(m => m.at || !m.known)
      .sort((a, b) => b.percent - a.percent)
  };
}
