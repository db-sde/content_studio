// Finds words in a text, but not inside longer ones: "MBA" isn't in "EMBA". Spaces and line breaks count as the same.
export const wholeWords = (words) => new RegExp(
  `(?<![\\p{L}\\p{N}])${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}])`, 'gu'
);

// Each word of a text, in small letters and with its place: [{ word, from, to }]. Punctuation doesn't count, so two texts
// with the same wording have the same words.
export const eachWord = (text) => [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
  .map(({ 0: word, index }) => ({ word: word.toLowerCase(), from: index, to: index + word.length }));
