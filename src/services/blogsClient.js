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
// Drops a suggested link, or takes that back.
export const setLinkDropped = (id, { url, dropped }) => putJSON(`/api/blogs/${id}/links/dropped`, { url, dropped }).then(r => r.check);
// How the blog's Google Doc stands, or null.
export const getBlogDoc = (id) => getJSON(`/api/blogs/${id}/doc`).then(r => r.doc);
// { drafting, brief }: how far Content Studio is with the blog's draft, { stage, doing, problem, stopped }, or null when a
// person has the blog; and what it found out before it wrote (Brief.jsx).
export const getDrafting = (id) => getJSON(`/api/blogs/${id}/drafting`);
export const tryDraftingAgain = (id) => postJSON(`/api/blogs/${id}/drafting/try-again`, {}).then(r => r.drafting);
// What someone changed the Google Doc to: { version, pictures, key }. `key` is what pullDriveVersion wants.
export const getDriveVersion = (id) => getJSON(`/api/blogs/${id}/drive-version`);
export const pullDriveVersion = (id, { version, key }) => postJSON(`/api/blogs/${id}/pull`, { version, key }).then(r => r.blog);
export const moveBlog = (id, { action, version, message }) => postJSON(`/api/blogs/${id}/actions`, { action, version, message }).then(r => r.blog);
