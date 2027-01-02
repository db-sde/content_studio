import { BLOG_STAGES, DRAFTING_STAGES, listOf, missingInDraft, waitsFor } from '../config/blogs.js';

// How the board sorts blogs (Board.jsx).
export const BOARD_TABS = [
  { key: 'all', name: 'All', stages: Object.keys(BLOG_STAGES).filter(stage => stage !== 'rejected') },
  { key: 'topics', name: 'Topics to approve', stages: ['topic_suggested'] },
  { key: 'drafting', name: 'Drafting', stages: ['topic_approved', 'drafting', 'checks'] },
  { key: 'senior', name: 'Senior review', stages: ['senior_review'] },
  { key: 'admin', name: 'Admin review', stages: ['admin_review'] },
  { key: 'wordpress', name: 'WordPress drafts', stages: ['wp_draft'] },
  { key: 'published', name: 'Published', stages: ['published'] },
  { key: 'rejected', name: 'Rejected', stages: ['rejected'] }
];

export const NEXT_RUN = 'within 15 minutes by day and an hour at night';

// Where an approved blog is on its way to the website: { short, text, turn, look, ready }, or null for any other. `turn`: who it
// waits for, 'admin', 'writer' (who adds the images in WordPress) or null. `look`: something is wrong, and it doesn't go on
// without the Admin. `ready`: the Admin can publish it. `post`: how it stands in WordPress (postStatus in
// server/repositories/blogWordpressRepo.js).
export function wordpressLine({ stage, post, doc_changed: docChanged, doc_problem: docProblem, wordpressReady }) {
  if (stage !== 'wp_draft') return null;
  if (post?.there) return draftLine(post);
  if (post?.status === 'other_site') return wrong('On another website', `Its draft is on ${post.site}, and blogs go to another website now. Take the approval back and approve it again to make it there.`);
  if (post?.status) return wrong('Deleted in WordPress', 'Its draft was deleted in WordPress. Take the approval back to change the blog. Approved again, it gets a new draft.');
  if (docChanged) return wrong('Not sent to WordPress', 'It wasn\'t sent to WordPress: someone changed the Google Doc after the approval.');
  if (post?.problem) return wrong('Not in WordPress yet', `It isn't in WordPress yet. ${post.problem} It's tried again by itself.`);
  if (!wordpressReady) return line('Waits for WordPress', 'It waits here: Content Studio isn\'t connected to WordPress for blogs yet.');
  if (docProblem) return wrong('Waits for its Google Doc', `It goes to WordPress once its Google Doc is saved. ${docProblem}`);
  return line('Goes to WordPress soon', `It goes to WordPress ${NEXT_RUN}. Nothing goes live by that.`);
}
const line = (short, text, turn = null) => ({ short, text, turn, look: false, ready: false });
const wrong = (short, text) => ({ ...line(short, text, 'admin'), look: true });

// The same once WordPress has the draft.
function draftLine({ site, status, complete, problem, details }) {
  if (status === 'no_access') return wrong('Has another author now', `Somebody else is the author of its draft on ${site} now, so Content Studio can't see it. Change the author back there, or publish it there. Content Studio notices both by itself.`);
  if (problem) return wrong(complete ? 'Look at it in WordPress' : 'Not complete in WordPress', `The draft is in WordPress. ${problem}${complete ? '' : ' It\'s tried again by itself.'}`);
  if (!complete) return line('Going to WordPress', 'It\'s going to WordPress now.');
  if (status === 'publish') return line('Live on the website', `It was put live in WordPress, on ${site}.`);
  if (status === 'future') return line('Scheduled in WordPress', `WordPress puts it live on ${site} by itself, on the date that's set there.`);
  if (status === 'private') return wrong('Private in WordPress', `It was made private on ${site}, so readers can't see it. Make it a draft again there to publish it.`);
  if (!details) return line('Draft in WordPress', `The draft is on ${site}. Readers can't see it yet.`);
  const missing = missingInDraft(details);
  if (!missing.length) return { ...line('Ready to publish', `The draft on ${site} has images, a category and tags. Readers can't see it yet.`, 'admin'), ready: true };
  const text = `The draft is on ${site}. Before it can go live, it still needs ${listOf(missing)}.`;
  if (details.mainImage) return line(`Waiting for ${listOf(missing)}`, text, 'admin');
  return line('Waiting for images', `${text}${details.images ? ' It has images in its text, but none is set as the featured image.' : ''}`, 'writer');
}

// How many images its draft has. `details`: what it has (migration 036).
export const imagesLine = ({ images, mainImage }) => (images ? `${images}${mainImage ? '' : ', none is featured'}` : 'None yet');
// Its categories, or its tags.
export const namesLine = (names) => names.join(', ') || 'None yet';

// A blog's stage in a few words.
export const stageLabel = ({ stage, post }) => (stage === 'wp_draft' && post?.there ? 'WordPress draft' : BLOG_STAGES[stage].label);

// Who a blog on the board waits for: a role, 'writer' or null. A draft that Content Studio can't go on with waits for the Senior.
function roleFor(blog) {
  const approved = wordpressLine(blog);
  if (approved) return approved.turn;
  return blog.draft_stopped ? 'senior' : waitsFor(blog.stage, blog.autoDrafts);
}

// Whether a blog waits for this person. In Admin review and after it that's the Admin. Before that it's whoever has the blog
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
  if (role === 'writer') return 'Writer';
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

// How it goes with a draft that Content Studio is working on, in a line.
export function draftingLine(drafting) {
  if (drafting?.problem) return drafting.stopped ? drafting.problem : `${drafting.problem} It's tried again by itself.`;
  return drafting?.doing || `Goes on at the next run, ${NEXT_RUN}.`;
}

// Where this month ends up if blogs go on being published as so far. A month is one in India.
export function paceLine(published, now = Date.now()) {
  if (!published) return 'none yet this month';
  const inIndia = new Date(now + 5.5 * 60 * 60 * 1000);
  const days = new Date(Date.UTC(inIndia.getUTCFullYear(), inIndia.getUTCMonth() + 1, 0)).getUTCDate();
  return `on pace for ${Math.round((published / inIndia.getUTCDate()) * days)} by month end`;
}

// What the person is told once a blog has moved.
export const MOVED = {
  approve_topic: 'Topic approved.',
  approve_and_write: 'Topic approved. This blog is yours to write.',
  reject_topic: 'Topic rejected. It stays in the list of rejected topics.',
  send_to_admin: 'Sent to the Admin.',
  send_back: 'Sent back to the Senior, with your note.',
  approve: 'Approved. Nothing is live yet: it becomes a draft in WordPress first.',
  take_back: 'The approval is taken back. The blog is in your review again.',
  redraft: 'Content Studio writes it again, with your note.',
  pull: 'The Google Doc\'s version is in Content Studio now.'
};
