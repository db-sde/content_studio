import { BLOG_STAGES, DRAFTING_STAGES, waitsFor } from '../config/blogs.js';

// How the board sorts blogs (Board.jsx).
export const BOARD_TABS = [
  { key: 'all', name: 'All', stages: Object.keys(BLOG_STAGES).filter(stage => stage !== 'rejected') },
  { key: 'topics', name: 'Topics to approve', stages: ['topic_suggested'] },
  { key: 'drafting', name: 'Drafting', stages: ['topic_approved', 'drafting', 'checks'] },
  { key: 'senior', name: 'Senior review', stages: ['senior_review'] },
  { key: 'admin', name: 'Admin review', stages: ['admin_review'] },
  { key: 'approved', name: 'Approved', stages: ['wp_draft'] },
  { key: 'published', name: 'Published', stages: ['published'] },
  { key: 'rejected', name: 'Rejected', stages: ['rejected'] }
];

// The role a blog on the board waits for. A draft that Content Studio can't go on with waits for the Senior.
const roleFor = (blog) => (blog.draft_stopped ? 'senior' : waitsFor(blog.stage, blog.autoDrafts));

// Whether a blog waits for this person. In Admin review that's the Admin. Before that it's whoever has the blog
// (the Admin too, when they write it themselves), or any Senior while nobody has it.
export function waitsForUser(blog, user) {
  const role = roleFor(blog);
  if (role === 'senior' && blog.senior_user_id) return blog.senior_user_id === user.id;
  return role === user.role;
}

export function withWhom(blog, user) {
  if (waitsForUser(blog, user)) return 'You';
  const role = roleFor(blog);
  if (role === 'admin') return 'Admin';
  if (!role && ['topic_approved', ...DRAFTING_STAGES].includes(blog.stage)) return 'Content Studio';
  return role === 'senior' ? blog.senior_name || 'Any Senior' : '–';
}

// What the board says about a blog's fact check: { text, look }. `look`: a person should.
export function factsLine(blog) {
  if (!blog.facts_checked) return { text: 'Facts not checked yet', look: false };
  if (blog.text_changed) return { text: 'Changed since the fact check', look: false };
  const n = blog.facts_to_look_at;
  return n ? { text: `${n} ${n === 1 ? 'fact' : 'facts'} to look at`, look: true } : { text: 'Facts checked', look: false };
}

// How many of its parts repeat text we already have, or ''.
export const repeatsLine = ({ parts_repeated: n }) => (n ? `${n} ${n === 1 ? 'part repeats' : 'parts repeat'} our own text` : '');

// What it says about the text on other websites: { text, look }, or null when nobody looked for that.
export function copiesLine({ copied_percent: percent, copied_over: over, copied_changed: changed }) {
  if (percent == null) return null;
  return changed ? { text: `Copyscape ${percent}%, changed since`, look: false } : { text: `Copyscape ${percent}%`, look: over };
}

export const NEXT_RUN = 'within 15 minutes by day and an hour at night';

// How it goes with a draft that Content Studio is working on, in a line.
export function draftingLine(drafting) {
  if (drafting?.problem) return drafting.stopped ? drafting.problem : `${drafting.problem} It's tried again by itself.`;
  return drafting?.doing || `Goes on at the next run, ${NEXT_RUN}.`;
}

// What the person is told once a blog has moved.
export const MOVED = {
  approve_topic: 'Topic approved.',
  reject_topic: 'Topic rejected. It stays in the list of rejected topics.',
  send_to_admin: 'Sent to the Admin.',
  send_back: 'Sent back to the Senior, with your note.',
  approve: 'Approved. It waits for WordPress now, and nothing is live yet.',
  take_back: 'The approval is taken back. The blog is in your review again.',
  redraft: 'Content Studio writes it again, with your note.',
  pull: 'The Google Doc\'s version is in Content Studio now.'
};
