import { listOf } from '../config/blogs.js';
import { lockedParts } from './lockedParts.js';

// What the editor's outline and Keywords tab say about a blog's text. `doc` is the editor's document.
export function describeText(doc) {
  const headings = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') headings.push({ level: node.attrs.level, text: node.textContent, pos });
    return !node.isTextblock;
  });
  return { headings, text: doc.textBetween(0, doc.content.size, ' ', ' '), protectedParts: lockedParts(doc).length };
}

// "Online MBA vs. Distance MBA" and "online mba vs distance mba" are the same words. Each word gets a space of its
// own on both sides, so that a phrase used twice in a row counts twice.
const wordsOf = (text) => ` ${String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '  ').trim()} `;

export function timesUsed(keyword, text) {
  const wanted = wordsOf(keyword);
  return wanted.trim() ? wordsOf(text).split(wanted).length - 1 : 0;
}

// Where a keyword is used, and what would help if it's missing somewhere it should be.
export function keywordUse({ keyword, role }, blog, { headings, text }) {
  const faq = (blog.faq || []).map(q => `${q.question} . ${q.answer}`).join(' . ');
  const inText = timesUsed(keyword, text);
  const places = {
    Title: timesUsed(keyword, blog.title) > 0,
    Meta: timesUsed(keyword, blog.meta_description) > 0,
    'First 100 words': timesUsed(keyword, text.split(/\s+/).filter(Boolean).slice(0, 100).join(' ')) > 0,
    H2: headings.some(h => h.level === 2 && timesUsed(keyword, h.text) > 0),
    FAQ: timesUsed(keyword, faq) > 0
  };
  let advice = '';
  if (role === 'primary') {
    const missing = Object.entries({ 'the title': places.Title, 'the meta description': places.Meta, 'the first 100 words': places['First 100 words'], 'a main heading (H2)': places.H2 })
      .filter(([, used]) => !used).map(([place]) => place);
    if (missing.length) advice = `The primary keyword should also be in ${listOf(missing)}.`;
  } else if (!inText) {
    advice = places.FAQ ? 'Only in the FAQ so far. Adding it to a section would help.' : 'Not used yet.';
  }
  return { times: inText + timesUsed(keyword, faq), places, advice };
}

// The keywords that are nowhere in the text or the FAQ.
export const missingKeywords = (blog, described) => blog.keywords.filter(k => k.keyword.trim() && !keywordUse(k, blog, described).times);
