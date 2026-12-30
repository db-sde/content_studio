// Protected parts of a blog: facts and keywords that have to stay word for word (the "locked" mark in
// blogExtensions.js). They only change when someone unlocks them first.

export const LOCK_NAMES = { fact: 'Protected fact', keyword: 'Protected keyword' };

// Every protected part of a text, in order: { from, to, text, kind }. A part that's half bold is still one part.
export function lockedParts(doc) {
  const parts = [];
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    let last = null;
    block.forEach((node, offset) => {
      const mark = node.marks.find(m => m.type.name === 'locked');
      if (!mark) { last = null; return; }
      const from = pos + 1 + offset;
      const text = node.isText ? node.text : '\n';
      if (last?.kind === mark.attrs.kind) {
        last.to = from + node.nodeSize;
        last.text += text;
      } else {
        last = { from, to: from + node.nodeSize, text, kind: mark.attrs.kind };
        parts.push(last);
      }
    });
    return false;
  });
  return parts;
}

// The protected part the cursor is in, or the selected words are in.
export function lockedPartAt({ doc, selection: { from, to, empty } }) {
  return lockedParts(doc).find(p => (empty ? p.from < from && from < p.to : p.from <= from && to <= p.to)) || null;
}

// The protected parts a change (a ProseMirror transaction) would alter, unlock or delete, as they are now. Moving
// one along with its section is fine.
export function brokenBy(tr) {
  const after = lockedParts(tr.doc);
  const copies = new Map();
  for (const part of after) copies.set(part.text, (copies.get(part.text) || 0) + 1);
  const takeCopy = (text) => {
    const n = copies.get(text) || 0;
    copies.set(text, n - 1);
    return n > 0;
  };

  const touched = lockedParts(tr.before).filter(part => {
    const from = tr.mapping.map(part.from, 1);
    const to = tr.mapping.map(part.to, -1);
    const intact = to > from && after.some(p => p.from <= from && p.to >= to) && tr.doc.textBetween(from, to, '\n', '\n') === part.text;
    if (intact) takeCopy(part.text);
    return !intact;
  });
  return touched.filter(part => !takeCopy(part.text));
}
