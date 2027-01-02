// Automated blogs: their stages, who may do what at each one, and what a blog needs before it moves on. Shared
// by the browser and the server, so a button shows exactly when the server would allow it.

export const BLOG_STAGES = {
  topic_suggested: { label: 'Topic to approve', step: 0 },
  topic_approved: { label: 'Topic approved', step: 1 },
  drafting: { label: 'Drafting', step: 1 },
  checks: { label: 'Checks', step: 1 },
  senior_review: { label: 'Senior review', step: 2 },
  admin_review: { label: 'Admin review', step: 3 },
  wp_draft: { label: 'Approved, waiting for WordPress', step: 4 },
  published: { label: 'Published', step: 5 },
  rejected: { label: 'Rejected', step: 0 }
};
export const BLOG_STEPS = ['Topic', 'Draft and checks', 'Senior review', 'Admin review', 'WordPress draft', 'Published'];

// What the team aims for.
export const BLOGS_A_MONTH = 150;

export const KEYWORD_ROLES = ['primary', 'secondary', 'tertiary'];

// The stages at which Content Studio itself has the blog: the job at Google works on it (server/blogDrafting/run.js).
export const DRAFTING_STAGES = ['drafting', 'checks'];
// After this many tries without getting further, a blog waits for a person.
export const MAX_DRAFTING_TRIES = 3;
// What a draft costs with its checks, in dollars: the average of five real ones, and Copyscape (1.23, checked 2027-01-01), and about
// 0.11 for the facts from other websites, which is an estimate.
export const DRAFT_PRICE_USD = 1.34;

// Every way a person can move a blog. `needs`: what must be filled in first (see missingIn). `needsMessage`: the
// person has to say why. `whenStopped`: only while Content Studio can't go on with it, or its drafts are switched off.
// `docPulledIn`: not while its Google Doc has changes that aren't in the blog yet. `notInWordPress`: not while WordPress has it.
const EDITORS = ['senior', 'admin'];
export const BLOG_ACTIONS = {
  approve_topic: { from: 'topic_suggested', to: 'topic_approved', roles: EDITORS, needs: 'topic' },
  // The same, for someone who writes it: in one go, so that Content Studio never starts on it.
  approve_and_write: { from: 'topic_suggested', to: 'senior_review', roles: EDITORS, needs: 'topic' },
  reject_topic: { from: 'topic_suggested', to: 'rejected', roles: EDITORS, needsMessage: true },
  // Content Studio writes the draft, unless a person starts first or it can't go on.
  start_writing: { from: 'topic_approved', to: 'senior_review', roles: EDITORS },
  take_over: { from: DRAFTING_STAGES, to: 'senior_review', roles: EDITORS, whenStopped: true },
  // Content Studio writes it again. The message says what should change.
  redraft: { from: 'senior_review', to: 'drafting', roles: EDITORS, needsMessage: true },
  send_to_admin: { from: 'senior_review', to: 'admin_review', roles: EDITORS, needs: 'blog' },
  send_back: { from: 'admin_review', to: 'senior_review', roles: ['admin'], needsMessage: true },
  // Nothing goes live by this: the job at Google makes a draft of it in WordPress (server/blogWordpress/send.js). Its text is
  // locked from here on. People work on it in WordPress then, and nothing may ever write over what they add there.
  approve: { from: 'admin_review', to: 'wp_draft', roles: ['admin'], needs: 'blog', docPulledIn: true },
  take_back: { from: 'wp_draft', to: 'admin_review', roles: ['admin'], notInWordPress: true },
  // Its draft in WordPress goes live (server/blogWordpress/publish.js), once that has all it needs (missingInDraft).
  publish: { from: 'wp_draft', to: 'published', roles: ['admin'] }
};

export const mayWorkOnBlogs = (role) => EDITORS.includes(role);
export const mayDo = (action, role, stage) => {
  const spec = BLOG_ACTIONS[action];
  return !!spec && [spec.from].flat().includes(stage) && spec.roles.includes(role);
};

// Whether WordPress has an approved blog, by its row (migration 036): not when its draft was deleted there, or is on another
// website than blogs go to now.
export const isInWordPress = (row) => !!row?.post_id && !['trash', 'gone', 'other_site'].includes(row.post_status);

// What a draft in WordPress still needs before the Admin can publish it, in words. `details`: what it has (migration 036).
export const missingInDraft = ({ mainImage, categories, tags }) => [
  !mainImage && 'a featured image', !categories.length && 'a category', !tags.length && 'tags'
].filter(Boolean);

// While the Admin has a blog, the Senior can only read it.
export function mayEditBlog(role, stage) {
  if (stage === 'admin_review') return role === 'admin';
  return mayWorkOnBlogs(role) && ['topic_suggested', 'topic_approved', 'senior_review'].includes(stage);
}

// Whose turn it is: the role a blog at this stage waits for, or null. An approved topic waits for Content Studio, or for a
// person while its drafts are switched off (no `autoDrafts`).
export function waitsFor(stage, autoDrafts) {
  if (['topic_suggested', 'senior_review'].includes(stage)) return 'senior';
  if (!autoDrafts && ['topic_approved', ...DRAFTING_STAGES].includes(stage)) return 'senior';
  return stage === 'admin_review' ? 'admin' : null;
}

// Whether a person should look at a claim that the fact check found (its statuses: server/ai/blogFactCheck.js).
export const needsLook = (claim) => !['matches', 'on_page', 'official', 'linked'].includes(claim.status);

// How much of a blog's part repeats another text of ours, word for word (server/ai/blogOverlap.js): { percent, look }, `look`
// when a person should look at it. `words`: how many the part has. `passages`: the repeated ones, with their own `words`.
// A few words in a row are the same by chance, or because there's no other way to say it, so a little is normal.
const REPEAT_PERCENT = 15;
const REPEAT_LEAST_WORDS = 20; // or a short part would be over the limit with one phrase
const REPEAT_LONG = 40; // in one go: a whole paragraph, however long the part is
export function repeatOf({ words, passages }) {
  const repeated = passages.reduce((sum, p) => sum + p.words, 0);
  const percent = Math.round((repeated / words) * 100);
  return { percent, look: (percent >= REPEAT_PERCENT && repeated >= REPEAT_LEAST_WORDS) || passages.some(p => p.words >= REPEAT_LONG) };
}

// How often Content Studio has Copyscape look for a draft's text on other websites (server/ai/blogCopies.js).
export const COPYSCAPE_RULES = ['first_month', 'every', 'one_in_five'];
export const ONE_IN = 5;
const FIRST_DAYS = 30;
// When the first 30 days end that every draft is checked in. Null before the first one was.
export const firstMonthEnds = (firstAt) => (firstAt ? new Date(new Date(firstAt).getTime() + FIRST_DAYS * 24 * 60 * 60 * 1000) : null);
// What a rule comes down to now: 'every' or 'one_in_five'. `firstAt`: when the first draft was checked. `over`: how many had
// too much copied text. After the first 30 days, one is enough to go on with every draft.
export function copyscapeNow({ rule, firstAt, over }, now = new Date()) {
  if (rule !== 'first_month') return rule;
  return firstAt && now >= firstMonthEnds(firstAt) && !over ? 'one_in_five' : 'every';
}
// What a search costs, in dollars: 3 cents for the first 200 words and 1 for each further 100, or a part of them.
export const copyscapePrice = (words) => (3 + Math.max(0, Math.ceil((words - 200) / 100))) / 100;

// The website's own pages. A link to one is no source for a fact, and putting it in changes nothing that the fact check
// looked at (textKey in server/repositories/blogsRepo.js has the same rule).
export const isOwnPage = (href) => /^https?:\/\/(?:[a-z0-9-]+\.)*degreebaba\.com(?:[/?#]|$)/i.test(href);
// With and without a "/" at the end, it's the same address.
export const addressKey = (href) => String(href || '').trim().replace(/\/+$/, '');

const isEmpty = (html) => !String(html || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
const primaryKeywordOf = (blog) => (blog.keywords || []).find(k => k.role === 'primary')?.keyword || '';

// What still has to be filled in before the action, in words for the person.
export function missingIn(blog, action) {
  const needs = BLOG_ACTIONS[action]?.needs;
  if (!needs) return [];
  const missing = [];
  if (!primaryKeywordOf(blog)) missing.push('a primary keyword');
  if (!String(blog.angle || '').trim()) missing.push('the angle');
  if (needs === 'topic') return missing;
  if (!String(blog.title || '').trim()) missing.push('the title');
  if (isEmpty(blog.body)) missing.push('the text');
  if (!String(blog.seo_title || '').trim()) missing.push('the SEO title');
  if (!String(blog.meta_description || '').trim()) missing.push('the meta description');
  if (!String(blog.slug || '').trim()) missing.push('the web address (slug)');
  if ((blog.faq || []).some(q => !q.question || !q.answer)) missing.push('a question or an answer in the FAQ');
  return missing;
}

// "the title, the text and the slug"
export const listOf = (words) => words.join(', ').replace(/, ([^,]*)$/, ' and $1');

// "Online MBA vs. Distance MBA?" -> "online-mba-vs-distance-mba"
export function slugOf(text) {
  return String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').slice(0, 100).replace(/^-+|-+$/g, '');
}
