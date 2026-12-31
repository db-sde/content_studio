import { eachWord } from './wholeWords.js';

// Wording that two texts share. What counts are the words (eachWord), not the punctuation or the layout.

export const RUN = 8; // this many words in a row are the same text, not chance

export const runsIn = (words) => words.slice(RUN - 1).map((_, i) => words.slice(i, i + RUN).map(w => w.word).join(' '));

// The passages of a text that are in another one, too: [{ text, words }]. `runs`: a Set of all the runs in that one.
export function passagesIn(text, runs) {
  const words = eachWord(text);
  const places = [];
  runsIn(words).forEach((run, i) => {
    if (!runs.has(run)) return;
    if (places.length && i <= places.at(-1).end) places.at(-1).end = i + RUN;
    else places.push({ start: i, end: i + RUN });
  });
  return places.map(({ start, end }) => ({ text: text.slice(words[start].from, words[end - 1].to), words: end - start }));
}
