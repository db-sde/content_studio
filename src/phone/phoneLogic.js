// The rules behind the Admin's phone screens, apart from the components so they can be tested
// without a browser (tests/reviewOnPhone.test.js, tests/blogReview.test.js, tests/blogWordpress.test.js).
import { copiesLine, factsLine, repeatsLine, wordpressLine } from '../blogs/boardRules.js';
import { BLOG_STAGES } from '../config/blogs.js';

// Asked once, when the app loads: a desktop window dragged narrow later must not swap the editor away
// from under someone. A phone held sideways is wide, hence the second rule.
export const isPhoneScreen = ({ width, coarsePointer, shortSide }) => width < 500 || (coarsePointer && shortSide < 600);

// Addresses are kept after the "#", so the phone's Back button works and a reload stays put.
export function parseRoute(hash) {
  const path = String(hash || '').replace(/^#/, '');
  if (path === '/activity') return { name: 'activity' };
  if (path === '/blogs') return { name: 'blogs' };
  const blog = /^\/blogs\/(\d{1,9})(?:\/(send-back|approve|take-back|publish))?$/.exec(path);
  if (blog?.[2] === 'publish') return { name: 'blog-publish', id: Number(blog[1]) };
  if (blog) return { name: 'blog', id: Number(blog[1]), sheet: blog[2] || null };
  const m = /^\/(pages|publish|published)\/(draft_\d+)(\/send-back)?$/.exec(path);
  if (!m || (m[3] && m[1] !== 'pages')) return { name: 'queue' };
  if (m[1] === 'pages') return { name: 'page', id: m[2], sendingBack: !!m[3] };
  return { name: m[1], id: m[2] };
}

export const PAGE_TYPES = [
  { id: 'university', label: 'University', tone: 'p', noun: 'University page' },
  { id: 'course', label: 'Course', tone: 'b', noun: 'Course page' },
  { id: 'specialization', label: 'Specialization', tone: 'o', noun: 'Specialization page' },
  { id: 'blog', label: 'Blog', tone: 'n', noun: 'Blog post' },
  { id: 'category', label: 'Category', tone: 'n', noun: 'Category page' }
];
export const pageTypeOf = (id) => PAGE_TYPES.find(t => t.id === id) || { id, label: 'Page', tone: 'n', noun: 'Page' };

// The type buttons above the list: "All", then only the types there are pages of.
export const typeChips = (items) => [
  { id: 'all', label: 'All', count: items.length },
  ...PAGE_TYPES.map(t => ({ id: t.id, label: t.label, count: items.filter(i => i.pageType === t.id).length })).filter(t => t.count > 0)
];

export const toApprove = (items) => items.filter(i => i.status === 'admin_review');
export const toPublish = (items) => items.filter(i => i.status === 'approved');
export const pathOfItem = (item) => (item.status === 'approved' ? `/publish/${item.id}` : `/pages/${item.id}`);

export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
export function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : words[0][1] || '')).toUpperCase();
}
const AVATAR_COLOURS = ['#6941c6', '#0f766e', '#c11574', '#175cd3', '#b54708', '#3538cd'];
export const avatarColour = (name) => AVATAR_COLOURS[[...String(name || '')].reduce((n, ch) => n + ch.codePointAt(0), 0) % AVATAR_COLOURS.length];

// --- Times ---------------------------------------------------------------------------------------
const MINUTE = 60_000;
const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
// Rounded: a day with a clock change isn't 24 hours long.
const daysBetween = (at, now) => Math.round((startOfDay(now) - startOfDay(at)) / (24 * 60 * MINUTE));

export const clockTime = (at) => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
export function dayLabel(at, now) {
  const days = daysBetween(at, now);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}
export function timeAgo(at, now) {
  const minutes = Math.floor((now - new Date(at).getTime()) / MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  const days = daysBetween(at, now);
  return days < 7 ? `${days} d ago` : dayLabel(at, now);
}

// --- Page preview --------------------------------------------------------------------------------
const HERO_CHIPS = [
  ['established_year', v => `Set up ${v}`], ['duration', v => v], ['mode', v => v], ['mode_of_learning', v => v], ['naac_grade', v => (/naac/i.test(v) ? v : `NAAC ${v}`)]
];
// The two or three facts under the title. A long one is left to the list of key facts below.
export function heroChips(fields) {
  const byKey = new Map(fields.map(f => [f.key, String(f.value || '').trim()]));
  return HERO_CHIPS.map(([key, text]) => (byKey.get(key) ? text(byKey.get(key)) : '')).filter(t => t && t.length <= 28).slice(0, 3);
}

// Only web addresses are opened or loaded from a page's text - never "javascript:" and the like.
export function safeUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}
// "https://staging.degreebaba.com/university/iim-raipur/" -> without the "https://".
export const shownUrl = (url) => String(url || '').replace(/^https?:\/\//i, '');

// The quick notes on the send-back sheet add a line; tapping one twice doesn't repeat it.
export const QUICK_NOTES = ['Add a source', 'Fix formatting', 'Missing field'];
export const BLOG_QUICK_NOTES = ['Check the facts', 'Add links to our pages', 'Fix formatting'];
export function addQuickNote(note, text) {
  const lines = note.split('\n').map(l => l.trim());
  if (lines.includes(text)) return note;
  return note.trim() ? `${note.trimEnd()}\n${text}` : text;
}

// Who a page can go back to. The intern row names the page's intern; a Micro App page nobody has
// taken goes back to all of them.
export function sendBackTargets({ reviewer, writer }) {
  return [
    { id: 'senior', name: reviewer || 'The Senior', detail: 'Senior review · all Seniors see it', button: reviewer ? firstName(reviewer) : 'the Senior' },
    { id: 'intern', name: writer || 'All interns', detail: 'Intern editing', button: writer ? firstName(writer) : 'the interns' }
  ];
}

// --- Blogs ---------------------------------------------------------------------------------------
// Where a blog is, for the Admin: the badge at the top, and the line at the bottom of its screen.
const BLOG_STATUS = {
  admin_review: { label: 'Your review', tone: 'b', note: 'Approving asks once more. Nothing goes live by it.' },
  wp_draft: { label: 'Approved', tone: 'g', note: 'Nothing is live yet.' }, // wordpressLine says more
  senior_review: { label: 'With the Senior', tone: 'n', note: 'This blog is with the Senior now. It comes back here when they send it to you.' },
  published: { label: 'Published', tone: 'g', note: 'This blog is published.' }
};
export const blogStatus = (stage) => BLOG_STATUS[stage]
  || { label: BLOG_STAGES[stage].label, tone: 'n', note: 'This blog is being written. It comes back here when the Senior sends it to you.' };

// What the list says about the checks of a blog that waits for the Admin: [{ text, tone }]. Green only for what was checked,
// for the text as it is now.
export function blogBadges(blog) {
  const facts = factsLine(blog);
  const copies = copiesLine(blog);
  const repeats = repeatsLine(blog);
  const badge = (text, look, fine) => ({ text, tone: look ? 'a' : fine ? 'g' : 'n' });
  return [
    blog.doc_changed && badge('Google Doc changed', true),
    badge(facts.text, facts.look, blog.facts_checked && !blog.text_changed),
    copies && badge(copies.text, copies.look, !blog.copied_changed),
    repeats && badge(repeats, true),
    blog.own_links ? badge(`${blog.own_links} ${blog.own_links === 1 ? 'link' : 'links'}`) : badge('No links to our pages', true)
  ].filter(Boolean);
}

const amount = (n, one, more) => `${n} ${n === 1 ? one : more}`;
const imagesText = ({ mainImage, images }) => (images ? `${amount(images, 'image', 'images')}${mainImage ? ' added' : ', none is featured'}` : 'No images yet');
const categoriesText = ({ categories: { length } }) => (length > 1 ? `${length} categories` : 'Category');

// An approved blog in the list of WordPress drafts: { to, badge, lines, text }. `lines`: what its draft has and what it still
// needs, [{ done, text }]. `text`: how it stands, when that's something else.
export function draftCard(blog) {
  const { short, text, turn, look, ready } = wordpressLine(blog);
  const { there, details } = blog.post || {};
  const to = `/blogs/${blog.id}${there ? '/publish' : ''}`;
  const badge = (tone) => ({ text: short, tone });
  if (look || !turn) return { to, badge: badge(look ? 'r' : 'n'), lines: [], text };
  const { mainImage, categories, tags } = details;
  const inTags = categories.length
    ? `${categoriesText(details)}${tags.length ? ` and ${amount(tags.length, 'tag', 'tags')} set` : ' set, no tags yet'}`
    : tags.length ? `${amount(tags.length, 'tag', 'tags')} set, no category yet` : 'Category and tags not set';
  return {
    to, badge: badge(ready ? 'g' : 'a'), text: '',
    lines: [{ done: mainImage, text: imagesText(details) }, { done: categories.length > 0 && tags.length > 0, text: inTags }]
  };
}

// The same before it's published, one thing at a time: [{ done, title, detail }].
export function draftParts(details) {
  const { mainImage, images, categories, tags } = details;
  return [
    { done: mainImage, title: imagesText(details), detail: mainImage ? 'With a featured image' : images ? 'One of them still has to be set as the featured image in WordPress' : 'The writer adds them in WordPress' },
    { done: categories.length > 0, title: categories.length ? `${categoriesText(details)} set` : 'No category yet', detail: categories.join(', ') || 'You set it in WordPress' },
    { done: tags.length > 0, title: tags.length ? `${amount(tags.length, 'tag', 'tags')} set` : 'No tags yet', detail: tags.join(', ') || 'You set them in WordPress' }
  ];
}

// The WordPress drafts as the list shows them: what can be published first, then what something is wrong with.
export function sortDrafts(blogs) {
  const place = (blog) => { const { ready, look } = wordpressLine(blog); return ready ? 0 : look ? 1 : 2; };
  return [...blogs].sort((a, b) => place(a) - place(b));
}

// The line under "Blogs".
export function blogsLine(blogs, tab) {
  const at = blogs.filter(blog => blog.stage === tab);
  if (tab === 'admin_review') return at.length ? `${at.length} to review` : 'Nothing waiting on you';
  const ready = at.filter(blog => wordpressLine(blog).ready).length;
  return `${amount(at.length, 'WordPress draft', 'WordPress drafts')}${ready ? ` · ${ready} ready to publish` : ''}`;
}

// The blog to go on with after `id`: the first one to review, or else to publish. Null when there is none.
export function nextBlog(blogs, id) {
  const others = blogs.filter(blog => blog.id !== id);
  const review = others.find(blog => blog.stage === 'admin_review');
  if (review) return { blog: review, to: `/blogs/${review.id}`, label: 'Review the next blog' };
  const publish = others.find(blog => wordpressLine(blog)?.ready);
  return publish ? { blog: publish, to: `/blogs/${publish.id}/publish`, label: 'Publish the next blog' } : null;
}

// --- Publishing ----------------------------------------------------------------------------------
// A line about something WordPress didn't take, with the field's name in words:
// "linked_course (...)" -> "Linked course (...)".
export function notSentLine(line) {
  const [, field, rest] = /^([\w.[\]-]+)( \(.*)$/s.exec(line) || [];
  const words = field ? field.replace(/\[(\d+)\]/g, (_, n) => ` ${Number(n) + 1}`).replace(/[._-]+/g, ' ').trim() + rest : line;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// What the publish screen says and offers, from the server's check (checkBeforePublish).
export function publishPlan(check) {
  const { mode, site, recreated, changes = [] } = check;
  const where = site.staging ? 'staging' : 'the live site';
  if (mode === 'taken') return { canPublish: false, title: 'Another page is already here', detail: 'It wasn\'t made from this draft' };
  if (mode === 'update') {
    return {
      canPublish: true,
      title: 'Updates the page',
      detail: changes.length ? `${changes.length} ${changes.length === 1 ? 'field' : 'fields'} will change` : 'No text will change; images are sent again',
      button: `Update on ${where}`,
      busy: 'Updating'
    };
  }
  return {
    canPublish: true,
    title: 'New page',
    detail: recreated ? 'The one published earlier was deleted on WordPress' : 'No page at this address yet',
    button: `Publish to ${where}`,
    busy: 'Publishing'
  };
}

// Whether the page went up since `before` (both: `published` from GET /review/pages/:id). Asked after a
// publish that ended without an answer: the page may be live all the same.
export const wentLive = (before, after) => !!after?.url && (after.at !== (before?.at ?? null) || after.url !== before?.url);

// --- Activity ------------------------------------------------------------------------------------
export const ACTIVITY_TABS = [
  { id: 'all', label: 'All', keep: () => true },
  { id: 'received', label: 'Sent to me', keep: a => a.toMe },
  { id: 'sent', label: 'Sent by me', keep: a => a.direction === 'sent' }
];

// One line, in parts: { who, before, title, after, badge, tone }.
export function activityLine(item) {
  const who = item.direction === 'sent' ? 'You' : item.byParser ? 'Document Parser' : firstName(item.by);
  const to = item.toMe ? 'you' : item.to ? firstName(item.to) : { senior: 'the Senior', admin: 'the Admin', intern: 'the interns' }[item.toRole] || 'the team';
  const line = (before, after, badge, tone) => ({ who, before, title: item.title, after, badge, tone });
  switch (item.type) {
    case 'published': return line('published', '', 'Published', 'g');
    case 'approved': return line('approved', '', 'Approved', 'g');
    case 'sent_to_admin': return line('sent', `to ${to}`, 'Admin review', 'b');
    case 'sent_to_senior': return line(item.byParser ? 'imported' : 'finished', '', 'Senior review', 'n');
    case 'reverted_to_senior':
    case 'reverted_to_intern': return line('sent', `back to ${to}`, 'Sent back', 'a');
    case 'assigned_to_intern': return line('gave', `to ${to}`, 'Assigned', 'n');
    case 'unassigned_from_intern': return line('took', `back from ${to}`, 'Unassigned', 'n');
    case 'sent_to_interns': return item.byParser ? line('imported', 'from the Micro App', 'New draft', 'n') : line('sent', `to ${to}`, 'Intern editing', 'n');
    default: return line('moved', '', 'Moved', 'n');
  }
}

// Newest first, under a heading per day; a day's Micro App imports become one line, where the newest was.
export function groupActivity(items, now) {
  const days = [];
  for (const item of items) {
    const label = dayLabel(item.at, now);
    let day = days.find(d => d.label === label);
    if (!day) days.push(day = { label, entries: [] });
    const imports = item.byParser && day.entries.find(e => e.imports);
    if (imports) imports.imports.push(item);
    else day.entries.push(item.byParser ? { id: item.id, imports: [item] } : { id: item.id, item });
  }
  return days;
}
