import { bulkDraftAction } from '../services/draftsClient.js';

// Runs a bulk action (POST /api/drafts/bulk) on many drafts in batches, so the progress banner can
// count up as it goes and a long selection never becomes one request long enough to time out on the
// way through Vercel. `onProgress(doneSoFar)` after each batch. If a batch can't reach the server at
// all, the rest aren't tried (each would fail the same way) and are reported as failed with that
// reason. Returns { done, unchanged, failed } like the endpoint, summed over the batches.
export const BULK_CHUNK_SIZE = 20;

export async function runBulkInChunks(ids, payload, onProgress = () => {}, { send = bulkDraftAction, size = BULK_CHUNK_SIZE } = {}) {
  const total = { done: [], unchanged: [], failed: [] };
  for (let i = 0; i < ids.length; i += size) {
    const chunk = ids.slice(i, i + size);
    try {
      const r = await send(chunk, payload);
      total.done.push(...r.done);
      total.unchanged.push(...r.unchanged);
      total.failed.push(...r.failed);
    } catch (e) {
      const error = e.message || 'The server didn\'t answer';
      total.failed.push(...ids.slice(i).map(id => ({ id, error })));
      onProgress(ids.length);
      break;
    }
    onProgress(Math.min(i + size, ids.length));
  }
  return total;
}
