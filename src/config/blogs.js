// Automated blogs: their stages, who may do what at each one, and what a blog needs before it moves on. Shared
// by the browser and the server, so a button shows exactly when the server would allow it.

export const BLOG_STAGES = {
  topic_suggested: { label: 'Topic to approve', step: 0 },
  topic_approved: { label: 'Topic approved', step: 1 },
  drafting: { label: 'Drafting', step: 1 },
  checks: { label: 'Checks', step: 1 },
  senior_review: { label: 'Senior review', step: 2 },
  admin_review: { label: 'Admin review', step: 3 },
  wp_draft: { label: 'WordPress draft', step: 4 },
  published: { label: 'Published', step: 5 },
  rejected: { label: 'Rejected', step: 0 }
};
export const BLOG_STEPS = ['Topic', 'Draft and checks', 'Senior review', 'Admin review', 'WordPress draft', 'Published'];

export const KEYWORD_ROLES = ['primary', 'secondary', 'tertiary'];

// The stages at which Content Studio itself has the blog: the job at Google works on it (server/blogDrafting/run.js).
export const DRAFTING_STAGES = ['drafting', 'checks'];
// After this many tries without getting further, a blog waits for a person.
export const MAX_DRAFTING_TRIES = 3;

// Every way a person can move a blog. `needs`: what must be filled in first (see missingIn). `needsMessage`: the
// person has to say why. `whenStopped`: only while Content Studio can't go on with it, or its drafts are switched off.
const EDITORS = ['senior', 'admin'];
export const BLOG_ACTIONS = {
  approve_topic: { from: 'topic_suggested', to: 'topic_approved', roles: EDITORS, needs: 'topic' },
  reject_topic: { from: 'topic_suggested', to: 'rejected', roles: EDITORS, needsMessage: true },
  // Content Studio writes the draft, unless a person starts first or it can't go on.
  start_writing: { from: 'topic_approved', to: 'senior_review', roles: EDITORS },
  take_over: { from: DRAFTING_STAGES, to: 'senior_review', roles: EDITORS, whenStopped: true },
  // Content Studio writes it again. The message says what should change.
  redraft: { from: 'senior_review', to: 'drafting', roles: EDITORS, needsMessage: true },
  send_to_admin: { from: 'senior_review', to: 'admin_review', roles: EDITORS, needs: 'blog' },
  send_back: { from: 'admin_review', to: 'senior_review', roles: ['admin'], needsMessage: true }
};

export const mayWorkOnBlogs = (role) => EDITORS.includes(role);
export const mayDo = (action, role, stage) => {
  const spec = BLOG_ACTIONS[action];
  return !!spec && [spec.from].flat().includes(stage) && spec.roles.includes(role);
};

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
export const needsLook = (claim) => !['matches', 'linked'].includes(claim.status);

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
  return missing;
}

// "the title, the text and the slug"
export const listOf = (words) => words.join(', ').replace(/, ([^,]*)$/, ' and $1');

// "Online MBA vs. Distance MBA?" -> "online-mba-vs-distance-mba"
export function slugOf(text) {
  return String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').slice(0, 100).replace(/^-+|-+$/g, '');
}
