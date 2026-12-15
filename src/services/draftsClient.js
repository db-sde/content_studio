import { getJSON, postJSON, putJSON, patchJSON, deleteJSON, postForm } from './httpClient.js';

export function listDrafts() {
  return getJSON('/api/drafts');
}

export function getDraft(id) {
  return getJSON(`/api/drafts/${id}`);
}

// Short status record only (no form data) - what the open-draft poll compares against.
export function getDraftStatus(id) {
  return getJSON(`/api/drafts/${id}/status`);
}

export function createDraft(pageType) {
  return postJSON('/api/drafts', { pageType });
}

export function saveDraft(id, formData) {
  return putJSON(`/api/drafts/${id}`, { formData });
}

export function deleteDraft(id) {
  return deleteJSON(`/api/drafts/${id}`);
}

export function generateAllFields(id, { fields, facts, onlyEmpty }) {
  return postJSON(`/api/drafts/${id}/generate-all-fields`, { fields, facts, onlyEmpty: !!onlyEmpty });
}

// Generic entry point for any status-transition action — App.jsx's note modal is shared across
// send-to-senior/send-to-admin/revert-to-intern/revert-to-senior, so it needs one call it can fire
// regardless of which action the user picked, rather than four near-identical wrapper calls.
export function setDraftStatus(id, action, message) {
  return patchJSON(`/api/drafts/${id}/status`, { action, message });
}

export function sendToSenior(id, message) {
  return setDraftStatus(id, 'send-to-senior', message);
}

export function sendToAdmin(id, message) {
  return setDraftStatus(id, 'send-to-admin', message);
}

export function revertToIntern(id, message) {
  return setDraftStatus(id, 'revert-to-intern', message);
}

export function revertToSenior(id, message) {
  return setDraftStatus(id, 'revert-to-senior', message);
}

export function approveDraft(id) {
  return setDraftStatus(id, 'approve');
}

export function reopenDraft(id) {
  return setDraftStatus(id, 'reopen');
}

// Admin-only override: jump a draft directly to any of the 4 statuses regardless of where it
// currently is, bypassing the normal Intern -> Senior -> Admin chain.
export function adminSetDraftStatus(id, targetStatus, message) {
  return patchJSON(`/api/drafts/${id}/status`, { action: 'admin-set-status', targetStatus, message });
}

// Senior/Admin only. userId null clears the assignment (the draft falls back to its creator).
export function assignDraft(id, userId) {
  return patchJSON(`/api/drafts/${id}/assign`, { userId });
}

export function listAssignableInterns() {
  return getJSON('/api/drafts/assignable-interns');
}

export function setAllowInternAiEdit(id, allow) {
  return patchJSON(`/api/drafts/${id}/allow-intern-ai-edit`, { allow: !!allow });
}

export function getFullExport(id) {
  return getJSON(`/api/drafts/${id}/full-export`);
}

// Every note left on this draft at a hand-off, newest first (see RemarksPanel).
export function getDraftRemarks(id) {
  return getJSON(`/api/drafts/${id}/remarks`);
}

export function getCostSummary(id) {
  return getJSON(`/api/drafts/${id}/cost-summary`);
}

export function publishToWordPress(id) {
  return postJSON(`/api/drafts/${id}/publish-to-wordpress`, {});
}

// Hero / Certificate images (server/routes/draftImages.js): whether uploads are possible, the limits,
// and the details of each uploaded file - { configured, notConfiguredMessage, maxBytes, extensions, images }.
export function getDraftImages(id) {
  return getJSON(`/api/drafts/${id}/images`);
}

// Uploads one image into one image field; resolves { url, image, draft }. `onProgress(fraction)` as the
// file goes up (XMLHttpRequest: fetch can't report upload progress). `signal` cancels it.
export function uploadDraftImage(id, fieldKey, file, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/drafts/${id}/images/${encodeURIComponent(fieldKey)}`);
    xhr.withCredentials = true;
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.response);
      const message = xhr.response?.error
        || ([502, 503, 504].includes(xhr.status) ? 'The server was starting up and didn\'t answer in time. Try again in a minute.' : `Upload failed (${xhr.status})`);
      const err = new Error(message);
      err.status = xhr.status;
      err.code = xhr.response?.code;
      reject(err);
    };
    xhr.onerror = () => reject(new Error('Couldn\'t reach the server. Check the connection and try again.'));
    xhr.onabort = () => { const err = new Error('Upload cancelled'); err.name = 'AbortError'; reject(err); };
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

// Blog & Category Summary: uploads the Word file and returns { draft, existed, seoError }.
// `uploadKey` identifies this file (name, size, date) so sending it twice returns the same draft.
export function uploadSummaryDocument({ file, pageType, uploadKey }) {
  const form = new FormData();
  form.append('pageType', pageType);
  form.append('uploadKey', uploadKey);
  form.append('document', file);
  return postForm('/api/drafts/summary-upload', form);
}

// Rewrites one AI field of a blog / category draft from its stored document: { fieldKey, value }.
export function regenerateSummaryField(id, fieldKey) {
  return postJSON(`/api/drafts/${id}/summary-regenerate`, { fieldKey });
}

// Several drafts at once (server/routes/drafts.js POST /bulk). `payload`: { action: 'delete' } or
// { action: 'move', targetStatus?, assignTo? (intern id, or null to clear) }.
// Returns { done: [id], unchanged: [id], failed: [{ id, error }] }.
export function bulkDraftAction(ids, payload) {
  return postJSON('/api/drafts/bulk', { ids, ...payload });
}
