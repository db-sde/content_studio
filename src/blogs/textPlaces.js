import { RUN, passagesIn, runsIn } from '../utils/sameWords.js';
import { eachWord } from '../utils/wholeWords.js';

// Finds words in the editor's document: what a check of the blog said (factCheck.js, suggestedLinks.js, repeats.js,
// copies.js) is shown at its place in the text as it is now.

export const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const textIn = (node) => node.textBetween(0, node.content.size, ' ', ' ');

// The text's lines as the server saw them (linesOf in server/ai/blogFactCheck.js), where a table's row is one line:
// [{ text, heading, blocks: [{ text, pos }] }]. `pos`: where the block's text starts in the document.
export function linesIn(doc) {
  const lines = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'tableRow') {
      const cells = [];
      const blocks = [];
      node.forEach(cell => cells.push(oneLine(textIn(cell))));
      node.descendants((block, offset) => {
        if (block.isTextblock) blocks.push({ text: textIn(block), pos: pos + offset + 2 });
        return !block.isTextblock;
      });
      lines.push({ text: cells.join(' | '), heading: false, blocks });
      return false;
    }
    if (!node.isTextblock) return true;
    lines.push({ text: oneLine(textIn(node)), heading: node.type.name === 'heading', blocks: [{ text: textIn(node), pos: pos + 1 }] });
    return false;
  });
  return lines;
}

// Every place in a line where `sought` (a RegExp with the flag "g") is: [{ from, to }].
export const placesIn = (line, sought) => line.blocks.flatMap(({ text, pos }) => (
  [...text.matchAll(sought)].map(match => ({ from: pos + match.index, to: pos + match.index + match[0].length }))
));

export const overlap = (a, b) => a.from < b.to && b.from < a.to;

// The words of the text, one after the other, with their places: [{ word, from, to }]. `tables`: those in tables, too.
export function wordsOf(doc, { tables = true } = {}) {
  const words = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'table' && !tables) return false;
    if (!node.isTextblock) return true;
    for (const { word, from, to } of eachWord(textIn(node))) words.push({ word, from: pos + 1 + from, to: pos + 1 + to });
    return false;
  });
  return words;
}

const joined = (words) => ` ${words.map(w => w.word).join(' ')} `;

// What's left in `words` of the passages that a check found: [{ text, words, at: { from, to } }]. Changing a word in the
// middle of a long one doesn't make it go: what's before and after it is still the same.
export function passagesLeft(passages, words) {
  const text = joined(words);
  const runs = new Set(runsIn(words));
  const placeOf = (sought) => {
    const at = text.indexOf(joined(sought));
    if (at === -1) return null;
    const first = text.slice(0, at).split(' ').length - 1;
    return { from: words[first].from, to: words[first + sought.length - 1].to };
  };
  return passages.flatMap(p => (p.words < RUN ? [p] : passagesIn(p.text, runs))).map((p) => {
    const sought = eachWord(p.text);
    return { ...p, at: placeOf(sought) || placeOf(sought.slice(0, RUN)) };
  }).filter(p => p.at);
}
