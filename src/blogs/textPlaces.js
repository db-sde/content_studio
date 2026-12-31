// Finds words in the editor's document: what a check of the blog said (factCheck.js, suggestedLinks.js) is shown at its
// place in the text as it is now.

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
