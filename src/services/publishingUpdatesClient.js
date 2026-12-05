import { getJSON, postJSON } from './httpClient.js';

// The Admin's Publishing updates panel (server/routes/wordpress.js). Admin only.
// { running, startedAt, finishedAt, total, done, updated: [{ title, pageType, postId, fields, link }],
//   unchanged, notLive: [{ title, pageType, postId, pageStatus }], failed: [{ title, error }], notApproved }
// - or { running: false } before the first run since the server started.
export const getPublishingUpdatesStatus = () => getJSON('/api/wordpress/publishing-updates');
export const startPublishingUpdates = () => postJSON('/api/wordpress/publishing-updates', {});
