import { getJSON, postJSON, putJSON } from './httpClient.js';

// Automated blogs (server/routes/blogs.js).
export const listBlogs = () => getJSON('/api/blogs');
export const getBlog = (id) => getJSON(`/api/blogs/${id}`).then(r => r.blog);
export const addTopic = ({ topic, keyword, reason }) => postJSON('/api/blogs', { topic, keyword, reason }).then(r => r.blog);
// `version`: the one the person was working on. Answers with the new one.
export const saveBlog = (id, { version, changes }) => putJSON(`/api/blogs/${id}`, { version, changes });
// A new text for one section, from Claude. `heading` is '' for the introduction. Nothing is saved.
export const rewriteSection = (id, { heading, html }) => postJSON(`/api/blogs/${id}/sections/rewrite`, { heading, html });
// How the blog's Google Doc stands, or null.
export const getBlogDoc = (id) => getJSON(`/api/blogs/${id}/doc`).then(r => r.doc);
// What someone changed the Google Doc to: { version, pictures, key }. `key` is what pullDriveVersion wants.
export const getDriveVersion = (id) => getJSON(`/api/blogs/${id}/drive-version`);
export const pullDriveVersion = (id, { version, key }) => postJSON(`/api/blogs/${id}/pull`, { version, key }).then(r => r.blog);
export const moveBlog = (id, { action, version, message }) => postJSON(`/api/blogs/${id}/actions`, { action, version, message }).then(r => r.blog);
