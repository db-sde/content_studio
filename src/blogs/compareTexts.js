// Two versions of a blog next to each other: the one here and the one in its Google Doc.

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A blog's text with its questions below it, as one piece of HTML.
export function textWithFaq({ body, faq }) {
  if (!faq.length) return body;
  const questions = faq.map(q => `<h3>${escape(q.question)}</h3>${q.answer.split(/\n+/).map(line => `<p>${escape(line)}</p>`).join('')}`);
  return `${body}<h2>Frequently asked questions</h2>${questions.join('')}`;
}

// What a part of a text says and looks like. Protection doesn't count: it's put back by itself.
function lookOf(node) {
  const parts = [];
  let marksBefore = '';
  node.forEach(child => {
    if (!node.isTextblock) { parts.push(lookOf(child)); return; }
    const marks = child.marks.filter(m => m.type.name !== 'locked').map(m => m.type.name + (m.attrs.href || '')).join('+');
    if (marks !== marksBefore) parts.push(`{${marks}}`);
    marksBefore = marks;
    parts.push(child.isText ? child.text : '\n');
  });
  return `<${node.type.name}${node.attrs.level || ''}>${parts.join('').trim()}`;
}

// The parts (headings, paragraphs, lists, tables) of one text, and whether the other has the same part somewhere:
// [{ node, isNew }]. Both are the editor's documents.
export function partsNotIn(doc, other) {
  const there = new Set();
  other.forEach(node => there.add(lookOf(node)));
  const parts = [];
  doc.forEach(node => { if (node.textContent.trim()) parts.push({ node, isNew: !there.has(lookOf(node)) }); });
  return parts;
}

const NAMES = [['title', 'Title'], ['seo_title', 'SEO title'], ['meta_description', 'Meta description'], ['slug', 'Web address (slug)'], ['summary', 'Summary']];

// The fields around the text that differ: [{ name, here, there }].
export const fieldsThatDiffer = (here, there) =>
  NAMES.filter(([field]) => here[field] !== there[field]).map(([field, name]) => ({ name, here: here[field], there: there[field] }));
