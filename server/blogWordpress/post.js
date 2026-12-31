// A blog as a WordPress post: its text as the blocks of WordPress's own editor, so that the writer can put images between
// them, and what goes in the post's fields. Pure, so it's unit-tested (tests/blogWordpress.test.js).
import { cleanSummaryHtml, readingTimeOf } from '../../src/config/summaryPages.js';
import { decoded } from '../utils/blogHtml.js';

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------------------------------------------------------------- the text as a tree

// [node], a node being a piece of text, '<br>' or { tag, start, children }. Every tag in a stored text is closed
// (cleanBlogHtml in utils/blogHtml.js).
function treeOf(html) {
  const root = { children: [] };
  const open = [root];
  for (const piece of html.split(/(<[^>]+>)/).filter(Boolean)) {
    const [, end, tag] = /^<(\/?)(\w+)/.exec(piece) || [];
    if (!tag) open.at(-1).children.push(piece);
    else if (tag === 'br') open.at(-1).children.push('<br>');
    else if (end) open.pop();
    else {
      const node = { tag, start: piece, children: [] };
      open.at(-1).children.push(node);
      open.push(node);
    }
  }
  return root.children;
}

const isList = (node) => ['ul', 'ol'].includes(node.tag);
const isInLine = (node) => typeof node === 'string' || ['a', 'strong', 'em', 'span'].includes(node.tag);
const isBlank = (node) => typeof node === 'string' && !node.trim();

// Protected parts are only marked in Content Studio.
const inside = (node) => node.children.map(htmlOf).join('');
function htmlOf(node) {
  if (typeof node === 'string') return node;
  return node.tag === 'span' ? inside(node) : `${node.start}${inside(node)}</${node.tag}>`;
}
// A list item or a table cell: WordPress has lines in there, no paragraphs.
const isLines = (nodes) => nodes.every(node => isInLine(node) || node.tag === 'p');
const linesOf = (nodes) => nodes.map(node => (node.tag === 'p' ? `${inside(node)}<br>` : htmlOf(node))).join('').replace(/(?:<br>)+$/, '');

// ---------------------------------------------------------------- the tree as blocks

// What a block is told, as WordPress writes it: nothing in it can end the comment it's in.
const settings = (attributes) => JSON.stringify(attributes).replace(/\\\\/g, '\\u005c').replace(/--/g, '\\u002d\\u002d').replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\\"/g, '\\u0022');
const block = (name, html, attributes) => `<!-- wp:${name}${attributes ? ` ${settings(attributes)}` : ''} -->\n${html}\n<!-- /wp:${name} -->`;

const paragraph = (html) => (html.replace(/<[^>]+>|&nbsp;|\s/g, '') ? block('paragraph', `<p>${html}</p>`) : '');
const heading = (html, level) => block('heading', `<h${level} class="wp-block-heading">${html}</h${level}>`, level === 2 ? null : { level });

// Null when it holds something that WordPress's own list or table can't, such as a table in a list.
function listItem(node) {
  const parts = node.children.filter(child => !isBlank(child));
  const firstList = parts.findIndex(isList);
  const words = firstList < 0 ? parts : parts.slice(0, firstList);
  const lists = firstList < 0 ? [] : parts.slice(firstList);
  if (!isLines(words) || !lists.every(isList)) return null;
  const inner = lists.map(list);
  return inner.includes(null) ? null : block('list-item', `<li>${linesOf(words)}${inner.join('\n\n')}</li>`);
}
function list(node) {
  const items = node.children.filter(child => child.tag === 'li').map(listItem);
  if (items.includes(null)) return null;
  const start = Number(/ start="(\d+)"/.exec(node.start)?.[1] || 1);
  const ordered = node.tag === 'ol' ? { ordered: true, ...(start === 1 ? {} : { start }) } : null;
  return block('list', `<${node.tag}${start === 1 ? '' : ` start="${start}"`} class="wp-block-list">${items.join('\n\n')}</${node.tag}>`, ordered);
}

function table(node) {
  const rows = node.children.flatMap(child => (child.tag === 'tbody' ? child.children : [child])).filter(child => child.tag === 'tr')
    .map(row => row.children.filter(cell => cell.tag));
  if (!rows.flat().every(cell => isLines(cell.children))) return null;
  const html = (some) => some.map(cells => `<tr>${cells.map(cell => `${cell.start}${linesOf(cell.children)}</${cell.tag}>`).join('')}</tr>`).join('');
  // A first row of only names is the table's heading, unless one of its cells goes on in the row below.
  const hasHeading = rows.length > 1 && rows[0].every(cell => cell.tag === 'th' && !/rowspan/.test(cell.start));
  const [top, rest] = hasHeading ? [rows.slice(0, 1), rows.slice(1)] : [[], rows];
  return block('table', `<figure class="wp-block-table"><table>${top.length ? `<thead>${html(top)}</thead>` : ''}<tbody>${html(rest)}</tbody></table></figure>`, { hasFixedLayout: false });
}

function blockOf(node) {
  if (node.tag === 'p') return paragraph(inside(node));
  if (node.tag === 'h2' || node.tag === 'h3') return heading(inside(node), Number(node.tag[1]));
  const own = isList(node) ? list(node) : node.tag === 'table' ? table(node) : null;
  return own || block('html', htmlOf(node)); // as it is
}

export function blocksOf(body) {
  const blocks = [];
  let loose = []; // text that's in no paragraph
  const endLoose = () => {
    blocks.push(paragraph(loose.map(htmlOf).join('').trim()));
    loose = [];
  };
  for (const node of treeOf(body)) {
    if (isInLine(node)) loose.push(node);
    else {
      endLoose();
      blocks.push(blockOf(node));
    }
  }
  endLoose();
  return blocks.filter(Boolean).join('\n\n');
}

// The questions as the FAQ block of the website's SEO plugin (Rank Math), which also tells Google that they are questions. A
// website without that plugin shows the same text.
function faqBlock(faq, blogId) {
  const questions = faq.map(({ question, answer }, i) => ({
    id: `faq-question-${blogId}-${i + 1}`, title: escape(question), content: escape(answer).replace(/\n/g, '<br>'), visible: true
  }));
  const items = questions.map(q => `<div class="rank-math-faq-item"><h3 class="rank-math-question">${q.title}</h3><div class="rank-math-answer">${q.content}</div></div>`);
  return block('rank-math/faq-block', `<div class="wp-block-rank-math-faq-block">${items.join('')}</div>`, { questions });
}

// ---------------------------------------------------------------- the post

// The website shows the summary in a box of its own: several lines as a list, one as a paragraph.
function summaryHtml(summary) {
  const text = escape(summary.trim());
  if (!text) return '';
  return text.includes('\n') ? cleanSummaryHtml(text) : `<p>${text}</p>`;
}

const plain = (html) => decoded(html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<\/?(?:a|span|strong|em)\b[^>]*>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

// { title, slug, content, fields }: `fields` are the website's own (ACF), which its blog design and its SEO details use.
export function postOf(blog) {
  const faq = blog.faq.filter(q => q.question && q.answer);
  return {
    title: escape(blog.title), // HTML there: WordPress would take “<” for a tag
    slug: blog.slug,
    content: [blocksOf(blog.body), ...(faq.length ? [heading('Frequently asked questions', 2), faqBlock(faq, blog.id)] : [])].join('\n\n'),
    fields: {
      complete_page_summary: summaryHtml(blog.summary),
      seo_title: blog.seo_title,
      meta_description: blog.meta_description,
      reading_time: readingTimeOf(plain(blog.body))
    }
  };
}

// Whether a post that WordPress has is this one, word for word: { title, content }, as they're stored there.
export const isSamePost = (found, post) => plain(found.title) === plain(post.title) && plain(found.content) === plain(post.content);
