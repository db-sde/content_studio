// Finds words in a text, but not inside longer ones: "MBA" isn't in "EMBA". Spaces and line breaks count as the same.
export const wholeWords = (words) => new RegExp(
  `(?<![\\p{L}\\p{N}])${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}])`, 'gu'
);
