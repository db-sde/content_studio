import { getJSON, postJSON, patchJSON } from './httpClient.js';

// The knowledge base's status and facts. Admin only.
export const getKnowledgeBase = () => getJSON('/api/knowledge-base');
export const syncNow = () => postJSON('/api/knowledge-base/sync', {});
export const listFacts = ({ view, limit }) => getJSON(`/api/knowledge-base/facts?view=${view}&limit=${limit}`).then(r => r.facts);
export const setFactChecked = (id, checked) => patchJSON(`/api/knowledge-base/facts/${id}`, { checked });
