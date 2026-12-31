import { getJSON } from './httpClient.js';

// What the Admin's phone screens read (server/routes/review.js). Approving, sending back and
// publishing go through draftsClient.js and blogsClient.js, as on the desktop.
export const getReviewQueue = () => getJSON('/api/review/queue');
export const getReviewPage = (id) => getJSON(`/api/review/pages/${id}`);
export const getPublishCheck = (id) => getJSON(`/api/review/pages/${id}/publish-check`);
// The blogs that wait for the Admin, and the approved ones.
export const getBlogsToReview = () => getJSON('/api/review/blogs');
export const getTeamActivity = () => getJSON('/api/review/activity');
