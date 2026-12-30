import { TextSelection } from '@tiptap/pm/state';
import { lockedParts } from './lockedParts.js';

// The section the cursor is in: a main heading (H2) and everything up to the next one, without the heading itself.
// The text before the first main heading is a section, too: { heading: '' }.
export function sectionAt(doc, pos) {
  let section = { heading: '', from: 0, to: doc.content.size };
  let done = false;
  doc.forEach((node, offset) => {
    if (done || node.type.name !== 'heading' || node.attrs.level !== 2) return;
    if (offset <= pos) section = { heading: node.textContent, from: offset + node.nodeSize, to: doc.content.size };
    else { section.to = offset; done = true; }
  });
  return section;
}

// Puts a new text in a section's place, with the cursor at its start: still in this section, so that asking for
// another new text is about the same one.
export function replaceSection(tr, { from, to }, newDoc) {
  tr.replaceWith(from, to, newDoc.content);
  return tr.setSelection(TextSelection.near(tr.doc.resolve(from)));
}

const plain = (text) => text.replace(/\s+/g, ' ').trim();

// The protected parts of a section that a new text (`newDoc`) for it doesn't have.
export function lostParts(doc, { from, to }, newDoc) {
  const newText = plain(newDoc.textBetween(0, newDoc.content.size, ' ', ' '));
  const parts = lockedParts(doc).filter(p => p.from >= from && p.to <= to).map(p => plain(p.text));
  return [...new Set(parts)].filter(text => !newText.includes(text));
}
