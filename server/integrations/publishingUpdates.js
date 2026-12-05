import { getDb } from '../db/index.js';
import { transformToACF } from '../../src/config/schemas.js';
import { getPublishSchemas } from '../repositories/fieldSettingsRepo.js';
import { publishingUpdates, pageTitle } from './wordpressAcf.js';
import { updateLivePageFields } from './wordpressClient.js';
import { queueChatbotSync, drainChatbotQueue } from './chatbotSync.js';

// "Apply publishing updates" (Admin): brings pages published before a change to how pages are
// published up to date, without re-publishing them. Re-publishing would send the whole draft again,
// overwriting whatever was edited in WordPress since (and would bring back a page that's been put in
// Trash); this changes only the fields the change affects (publishingUpdates), worked out against
// what each live page holds now. Pages in Trash, unpublished or deleted are left alone.
//
// Only approved drafts are used: a draft reopened for editing may hold unreviewed changes. When
// several drafts point at the same page, the most recently edited one counts.
//
// Runs in the background (a few hundred WordPress requests take longer than a request may wait);
// the Admin's panel polls publishingUpdatesStatus(). The status is kept in memory only.
const PAGE_TYPES = ['university', 'course', 'specialization'];

let state = null;
let running = null;

export function publishingUpdatesStatus() {
  return state || { running: false };
}

// For tests: resolves when the current run is done.
export function waitForPublishingUpdates() {
  return running || Promise.resolve();
}

export async function startPublishingUpdates() {
  if (running) {
    const err = new Error('Publishing updates are already being applied - wait for them to finish.');
    err.status = 409;
    throw err;
  }
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT id, page_type, status, wordpress_post_id, form_data_json FROM drafts
    WHERE wordpress_post_id IS NOT NULL AND page_type = ANY($1)
    ORDER BY updated_at DESC, id
  `, [PAGE_TYPES]);

  const seen = new Set();
  const pages = [];
  let notApproved = 0;
  for (const row of rows) {
    const key = `${row.page_type}:${row.wordpress_post_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (row.status !== 'approved') { notApproved++; continue; }
    pages.push(row);
  }

  state = {
    running: true, startedAt: new Date().toISOString(), finishedAt: null,
    total: pages.length, done: 0, updated: [], unchanged: 0, notLive: [], failed: [], notApproved
  };
  const run = state;

  running = (async () => {
    const schemas = await getPublishSchemas();
    let queued = false;
    for (const row of pages) {
      const formData = JSON.parse(row.form_data_json);
      const title = pageTitle(row.page_type, formData) || `${row.page_type} ${row.wordpress_post_id}`;
      const page = { draftId: row.id, pageType: row.page_type, postId: String(row.wordpress_post_id), title };
      try {
        const acf = transformToACF(formData, row.page_type, schemas[row.page_type]);
        const result = await updateLivePageFields(row.page_type, row.wordpress_post_id, (live) => publishingUpdates(acf, row.page_type, live));
        if (result.status === 'updated') {
          run.updated.push({ ...page, fields: result.fields, link: result.post.link || null });
          const chatbot = await queueChatbotSync({ draftId: row.id, pageType: row.page_type, published: result.post }, { drain: false });
          queued ||= chatbot.status === 'queued';
        } else if (result.status === 'unchanged') {
          run.unchanged++;
        } else {
          run.notLive.push({ ...page, pageStatus: result.pageStatus });
        }
      } catch (e) {
        console.error(`[publishing-updates] ${row.page_type} ${row.wordpress_post_id}: ${e.message}`);
        run.failed.push({ ...page, error: e.message });
      }
      run.done++;
    }
    if (queued) drainChatbotQueue().catch(e => console.warn('[chatbot] send failed:', e.message));
  })().catch(e => {
    console.error('[publishing-updates] stopped:', e.message);
    run.failed.push({ error: e.message });
  }).finally(() => {
    run.running = false;
    run.finishedAt = new Date().toISOString();
    running = null;
  });

  return state;
}
