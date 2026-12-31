import { listOf } from '../config/blogs.js';
import { missingKeywords } from './blogText.js';
import { NEXT_RUN } from './boardRules.js';
import { copiesNow } from './copies.js';
import { claimsNow } from './factCheck.js';
import { repeatsNow } from './repeats.js';
import { linksNow } from './suggestedLinks.js';

// The checks as the Admin sees them before approving a blog, on the computer (ReviewPage.jsx) and on the phone
// (src/phone/BlogReviewScreen.jsx), and what approving it leads to.

// [[what, more]], with `wordpressReady`: whether blogs have a website to go to yet.
export const afterApproval = ({ wordpressReady }) => [
  ['It becomes a draft in WordPress', wordpressReady ? `Content Studio does that ${NEXT_RUN}. Nothing goes live by it.` : 'Content Studio isn\'t connected to WordPress for blogs yet. Until it is, the blog waits here, and nothing goes live.'],
  ['The writer adds images', 'That\'s done in WordPress. You set a category and tags there.'],
  ['You publish', 'From here, once the draft has all of that. The blog is then added to the knowledge base.']
];

const count = (n, one, more) => `${n} ${n === 1 ? one : more}`;

// How a check stands when there's nothing in it to look at: `fine` only when it was made of the text as it is now.
function standing(check, key, fine) {
  if (check?.running) return { state: 'open', value: 'Checking now…' };
  if (!check?.result) return { state: 'open', value: 'Not checked', note: check?.problem || '' };
  if (check.textKey !== key) return { state: 'open', value: 'Changed since', note: 'The text changed after this check, so it has to be made again.' };
  return { state: 'ok', ...fine };
}

function facts(check, blog, doc) {
  const claims = check?.result ? claimsNow(check.result.claims, doc, blog) : [];
  const look = claims.filter(c => c.look).length;
  const value = `${claims.length - look} of ${claims.length}`;
  return look ? { state: 'look', value, note: `${look} to look at` } : standing(check, blog.text_key, { value: claims.length ? value : 'No figures in it' });
}

function copyscape(check, blog, doc) {
  // Without `matches`, the rule didn't pick this draft: nobody looked.
  const searched = check?.result?.matches;
  const copied = searched && copiesNow(check.result, doc, blog.copyscape.limit);
  if (copied?.look) return { state: 'look', value: `${copied.percent}% similar`, note: `More than the limit of ${blog.copyscape.limit}%` };
  const now = standing(searched ? check : { ...check, result: null }, blog.body_key, { value: `${copied?.percent}% similar` });
  if (searched || check?.running || now.note) return now;
  return { ...now, note: check?.result ? 'It wasn\'t this draft\'s turn: only some are checked.' : blog.copyscape.ready ? '' : 'Copyscape isn\'t connected yet.' };
}

function overlap(check, blog, doc) {
  const repeats = check?.result && repeatsNow(check.result, doc, blog);
  const look = repeats?.parts.filter(p => p.look).length;
  return look ? { state: 'look', value: `${repeats.percent}%`, note: `${count(look, 'part repeats', 'parts repeat')} text we already have` } : standing(check, blog.wording_key, { value: `${repeats?.percent}%` });
}

// The links that are in the text, whoever put them there. Suggestions nobody decided on are only mentioned.
function internalLinks(check, blog, doc) {
  const links = blog.ownLinks;
  const unknown = links.filter(link => !link.live).length;
  const undecided = linksNow(check?.result?.links || [], doc).filter(link => link.status === 'open').length;
  const note = undecided ? `${count(undecided, 'suggestion isn\'t', 'suggestions aren\'t')} decided yet` : '';
  if (!links.length) return { state: 'look', value: 'None', note: `The text links to no page of ours${note && `, and ${note}`}` };
  if (unknown) return { state: 'look', value: `${links.length - unknown} of ${links.length} live`, note: `${count(unknown, 'goes', 'go')} to an address that isn't one of the live pages we know` };
  return { state: 'ok', value: `${links.length}, ${links.length === 1 ? 'live' : 'all live'}`, note };
}

function keywords(blog, described) {
  const all = blog.keywords.filter(k => k.keyword.trim());
  const missing = missingKeywords(blog, described);
  const value = `${all.length - missing.length} of ${all.length}`;
  return missing.length ? { state: 'look', value, note: `Not in the text: ${listOf(missing.map(k => `“${k.keyword.trim()}”`))}` } : { state: 'ok', value };
}

// [{ key, name, value, note, state }]. `state`:
//   ok    checked, for the text as it is now, and nothing to look at
//   look  a person should look at it
//   open  not checked, or not for this text. That's never shown as if it were fine
// `checks`: { facts, links, overlap, copies } as they stand now, `doc` the blog's text and `described` what describeText
// says about it.
export function reviewChecks({ blog, checks, doc, described }) {
  return [
    { key: 'facts', name: 'Facts', ...facts(checks.facts, blog, doc) },
    { key: 'copies', name: 'Copyscape', ...copyscape(checks.copies, blog, doc) },
    { key: 'overlap', name: 'Overlap with our pages', ...overlap(checks.overlap, blog, doc) },
    { key: 'links', name: 'Internal links', ...internalLinks(checks.links, blog, doc) },
    { key: 'keywords', name: 'Keywords', ...keywords(blog, described) }
  ];
}

// All of them in a word or two.
export function inShort(rows) {
  const look = rows.filter(row => row.state === 'look').length;
  if (look) return { text: `${look} to look at`, state: 'look' };
  return rows.some(row => row.state === 'open') ? { text: 'Not all checked', state: 'open' } : { text: 'All clear', state: 'ok' };
}

// What isn't clear yet, for the question before approving: ["Facts: 2 to look at", "Copyscape: not checked"].
export const notClear = (rows) => rows.filter(row => row.state !== 'ok').map(({ name, value, note, state }) => {
  const why = state === 'look' ? note : value;
  return `${name}: ${why[0].toLowerCase()}${why.slice(1)}`;
});
