import { repeatOf } from '../config/blogs.js';
import { eachWord } from '../utils/wholeWords.js';
import { passagesLeft, wordsOf } from './textPlaces.js';

// Finds what the comparison with our own pages said (server/ai/blogOverlap.js) in the blog as it is now: a passage that the
// person has written differently since then is no repeat any more.

// { percent, parts }: how much of what was compared is still a repeat, and the parts it's in, those for a person to look at
// first. Each has `percent` and `look` (repeatOf), and only the passages that are still there, the longest first; `at` is
// where that one is in the text (none in the FAQ).
export function repeatsNow({ words, parts }, doc, fields) {
  if (!parts.length) return { percent: 0, parts: [] };
  const [inText, inFaq] = [wordsOf(doc, { tables: false }), eachWord(fields.faq.flatMap(q => [q.question, q.answer]).join('\n'))];
  const now = parts.map(part => {
    const passages = passagesLeft(part.passages, part.faq ? inFaq : inText).sort((a, b) => b.words - a.words);
    return { ...part, ...repeatOf({ words: part.words, passages }), passages, at: part.faq ? null : passages[0]?.at };
  }).filter(part => part.passages.length).sort((a, b) => b.look - a.look || b.percent - a.percent);
  return { percent: repeatOf({ words, passages: now.flatMap(part => part.passages) }).percent, parts: now };
}
