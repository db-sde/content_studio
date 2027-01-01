import { getJSON, postJSON, putJSON } from './httpClient.js';

// Automated blogs (server/routes/blogs.js).
export const listBlogs = () => getJSON('/api/blogs');
export const getBlog = (id) => getJSON(`/api/blogs/${id}`).then(r => r.blog);
export const addTopic = ({ topic, keyword, reason }) => postJSON('/api/blogs', { topic, keyword, reason }).then(r => r.blog);
// `version`: the one the person was working on. Answers with the new one.
export const saveBlog = (id, { version, changes }) => putJSON(`/api/blogs/${id}`, { version, changes });
// A new text for one section, from Claude. `heading` is '' for the introduction. Nothing is saved.
export const rewriteSection = (id, { heading, html }) => postJSON(`/api/blogs/${id}/sections/rewrite`, { heading, html });
// "Check again": compares every figure with our facts. Answers at once with the check, which then goes on:
// { running, problem, checkedAt, textKey, result } (server/ai/blogFactCheck.js says what's in the result).
export const startFactCheck = (id, { version }) => postJSON(`/api/blogs/${id}/fact-check`, { version }).then(r => r.check);
// How it stands now, and what the blog has cost so far: { check, costInr }.
export const getFactCheck = (id) => getJSON(`/api/blogs/${id}/fact-check`);
// The same for the search for links to our own pages (server/ai/blogLinks.js).
export const startLinkSearch = (id, { version }) => postJSON(`/api/blogs/${id}/links`, { version }).then(r => r.check);
export const getLinkSearch = (id) => getJSON(`/api/blogs/${id}/links`);
// The same for the comparison with our own pages (server/ai/blogOverlap.js).
export const startOverlapCheck = (id, { version }) => postJSON(`/api/blogs/${id}/overlap`, { version }).then(r => r.check);
export const getOverlapCheck = (id) => getJSON(`/api/blogs/${id}/overlap`);
// The same for the search on other websites, which is paid for (server/ai/blogCopies.js).
export const startCopyCheck = (id, { version }) => postJSON(`/api/blogs/${id}/copies`, { version }).then(r => r.check);
export const getCopyCheck = (id) => getJSON(`/api/blogs/${id}/copies`);
// What the Admin set for the blogs: { copyscape, updatedAt, updatedBy } (copyscapeStatus in server/ai/blogCopies.js).
export const getBlogSettings = () => getJSON('/api/blogs/settings').then(r => r.settings);
export const saveBlogSettings = ({ copyscape }) => putJSON('/api/blogs/settings', { copyscape }).then(r => r.settings);
// How people changed the wording of Content Studio's drafts, and the style that's learned from it, for the Admin: { examples,
// counts, inUse, proposal, lastTurnedOn, priceInr, autoDrafts } (stylePage in server/routes/blogs.js).
export const getBlogStyle = () => getJSON('/api/blogs/style').then(r => r.style);
// Leaves an example out, or takes that back. Answers with the same.
export const setExampleLeftOut = (id, leftOut) => putJSON(`/api/blogs/style/examples/${id}`, { leftOut }).then(r => r.style);
// "Find the rules": answers at once with the proposal, which Claude then works on: { id, running, problem, rules, examples,
// outdated } (getProposal in server/repositories/blogStyleRulesRepo.js).
export const findStyleRules = () => postJSON('/api/blogs/style/rules', {}).then(r => r.proposal);
export const getStyleProposal = () => getJSON('/api/blogs/style/proposal').then(r => r.proposal);
// `decision`: turn_on, keep (the version in use) or take_back (the change that was turned on last). Answers like getBlogStyle.
export const decideStyle = (id, decision) => postJSON(`/api/blogs/style/proposals/${id}`, { decision }).then(r => r.style);
// Drops a suggested link, or takes that back.
export const setLinkDropped = (id, { url, dropped }) => putJSON(`/api/blogs/${id}/links/dropped`, { url, dropped }).then(r => r.check);
// How the blog's Google Doc stands, or null.
export const getBlogDoc = (id) => getDocAndPost(id).then(r => r.doc);
// The same with its post in WordPress, or null: { doc, post } (postStatus in server/repositories/blogWordpressRepo.js).
export const getDocAndPost = (id) => getJSON(`/api/blogs/${id}/doc`);
// The Admin's look at the approved blogs' drafts in WordPress as they are now: { changed }, how many had something new.
export const lookAtWordPress = () => postJSON('/api/blogs/wordpress/look', {});
// The same for one blog, before it's published: { name, version, stage, approvedAt, post, pictures, docChanged, site }, `site`
// being { host, staging } and `pictures` the addresses of its first three.
export const getBlogPost = (id) => getJSON(`/api/blogs/${id}/wordpress`);
// { drafting, brief }: how far Content Studio is with the blog's draft, { stage, doing, problem, stopped }, or null when a
// person has the blog; and what it found out before it wrote (Brief.jsx).
export const getDrafting = (id) => getJSON(`/api/blogs/${id}/drafting`);
export const tryDraftingAgain = (id) => postJSON(`/api/blogs/${id}/drafting/try-again`, {}).then(r => r.drafting);
// What someone changed the Google Doc to: { version, pictures, key }. `key` is what pullDriveVersion wants.
export const getDriveVersion = (id) => getJSON(`/api/blogs/${id}/drive-version`);
export const pullDriveVersion = (id, { version, key }) => postJSON(`/api/blogs/${id}/pull`, { version, key }).then(r => r.blog);
export const moveBlog = (id, { action, version, message }) => postJSON(`/api/blogs/${id}/actions`, { action, version, message }).then(r => r.blog);

// Finding topics (server/routes/blogTopics.js).
// The topics that wait for approval, the newest search for them, and what it looks at: { on, here, threshold, topics, search, looksAt,
// priceInr } (listTopics and getLastSearch in server/repositories/blogTopicsRepo.js).
export const listTopics = () => getJSON('/api/blogs/topics');
// "Find topics now": answers with the search, which the job at Google then does.
export const findTopics = () => postJSON('/api/blogs/topics/searches', {}).then(r => r.search);
// What's known about one topic (topicPage in server/blogTopics/page.js).
export const getTopicChecks = (id) => getJSON(`/api/blogs/topics/${id}`);
// Has a topic looked into, or lets it go on after a problem. `fresh`: from the beginning. Answers like getTopicChecks.
export const checkTopic = (id, { fresh = false } = {}) => postJSON(`/api/blogs/topics/${id}/check`, { fresh });
// For the Admin: what a search looks at, and how a topic is scored (getTopicSettings in the same file).
export const getTopicSettings = () => getJSON('/api/blogs/topics/settings').then(r => r.settings);
export const saveTopicSettings = (settings) => putJSON('/api/blogs/topics/settings', settings).then(r => r.settings);
export const addCompetitor = (site) => postJSON('/api/blogs/topics/competitors', { site });
