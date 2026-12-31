// Keeps the knowledge base up to date by itself. Every 15 minutes it asks Google Drive whether anything changed,
// and reads the documents that did. Once a day it compares everything, in case Drive left a change out, along
// with the pages made in Content Studio, the published blogs and which pages are live. A page or blog published from here
// starts a sync.
//
// A run has several parts, and one that goes wrong doesn't stop the others: what it was is shown to the Admin,
// and the next run tries again.
//
// Either the app does this itself, or a job at Google does (job.js) and the app only leaves word in the database of
// what it's asked for (KB_SYNC_JOB).
import crypto from 'node:crypto';
import { config } from '../config.js';
import { getChangesToken, listChanges } from '../integrations/googleDrive.js';
import { listBlogFileIds } from '../repositories/blogDocsRepo.js';
import { saveSyncWish, takeSyncLease, renewSyncLease, endSync, saveDriveCheck, retryFailedPages } from '../repositories/kbRepo.js';
import { isoAfter } from '../utils/time.js';
import { knowledgeBaseConfigured, readMapHash, syncDocumentList } from './documents.js';
import { syncBlogPages } from './blogPages.js';
import { explainError } from './errors.js';
import { updateFacts } from './facts.js';
import { indexDuePages } from './indexer.js';
import { updateLivePages } from './livePages.js';
import { syncStudioPages } from './studioPages.js';

const MINUTE = 60 * 1000;
const EVERY_MS = 15 * MINUTE;
const FULL_CHECK_EVERY_MS = 24 * 60 * MINUTE;
// While a new version of the app is put online, the old one still runs for a moment. Only the server that holds
// the lease syncs, and one that was stopped halfway holds it for no longer than this.
const LEASE_MS = 5 * MINUTE;
const WHEN_BUSY_MS = 2 * MINUTE;
const SHOWN_ROWS = 50;

const thisServer = crypto.randomUUID();
let running = null; // the sync that's under way
let again = false; // asked for while one was

// Null when Drive no longer takes the token: then everything has to be compared.
async function changesSince(pageToken) {
  try {
    return await listChanges(pageToken);
  } catch (e) {
    if (!['refused', 'missing'].includes(e.kind)) throw e;
    return null;
  }
}

// What Content Studio itself writes for the blogs is no reason to list every document again: their Docs aren't in the
// content folders, and their rows are in another tab of the content sheet than its list of documents (`mapHash`).
async function documentsChanged(fileIds, mapHash) {
  const { sheetId } = config.knowledgeBase;
  const ours = await listBlogFileIds();
  if ([...fileIds].some(id => id !== sheetId && !ours.has(id))) return true;
  return fileIds.has(sheetId) && await readMapHash() !== mapHash;
}

// The token is from before the documents are listed, so a change made meanwhile is seen next time.
async function checkDrive({ pageToken, mapHash }) {
  const changes = pageToken && await changesSince(pageToken);
  if (changes && !await documentsChanged(changes.fileIds, mapHash)) return saveDriveCheck({ pageToken: changes.pageToken });
  const next = changes?.pageToken || await getChangesToken();
  const { lockedFolders, leftOut, mapHash: newMapHash } = await syncDocumentList();
  return saveDriveCheck({ pageToken: next, mapHash: newMapHash, listProblems: { lockedFolders, leftOut: leftOut.slice(0, SHOWN_ROWS) } });
}

async function runOnce() {
  const state = await takeSyncLease(thisServer, isoAfter(LEASE_MS));
  if (!state) return { busy: true, problem: null };
  const renewal = setInterval(() => {
    renewSyncLease(thisServer, isoAfter(LEASE_MS)).catch(e => console.warn('[kb] couldn\'t renew the lease:', e.message));
  }, MINUTE);

  const problems = new Set();
  const part = async (doing, work) => {
    try {
      const result = await work();
      if (result?.stopped) problems.add(result.stopped);
    } catch (e) {
      problems.add(explainError(e, doing));
    }
  };
  let fullCheckDone = false;
  try {
    const full = state.fullAsked || !state.lastFullCheckAt || state.lastFullCheckAt < isoAfter(-FULL_CHECK_EVERY_MS);
    await part('checking Google Drive', () => checkDrive(full ? {} : state));
    for (const draftId of full ? [null] : state.publishedDraftIds) {
      await part('reading the pages made in Content Studio', () => syncStudioPages(draftId));
      await part('checking which pages are live', () => updateLivePages(draftId));
    }
    await part('looking for published blogs', () => syncBlogPages({ onlyNew: !full }));
    fullCheckDone = full && !problems.size;

    if (state.fullAsked) await part('trying failed pages again', retryFailedPages);
    await part('reading pages', indexDuePages);
    await part('reading facts', updateFacts);
  } finally {
    clearInterval(renewal);
    await endSync(thisServer, { problem: [...problems].join(' ') || null, fullCheckDone });
  }
  return { busy: false, problem: [...problems].join(' ') || null };
}

// Brings the knowledge base up to date, with whatever was asked for (askForSync). Called while a sync is under way,
// it runs once more after that one. Returns { busy, problem }: `busy` when another server is at it.
export function syncKnowledgeBase() {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      let result;
      do {
        again = false;
        result = await runOnce();
      } while (again);
      return result;
    } finally {
      running = null;
    }
  })();
  return running;
}

export const syncUnderWay = () => running !== null;

// Asks for a sync (saveSyncWish says for what) without waiting for it. When a job does them, it's the job's next one.
export async function askForSync(wish) {
  await saveSyncWish(wish);
  if (!config.knowledgeBase.syncedByJob) syncKnowledgeBase().catch(e => console.error('[kb] sync:', e));
}

// Takes in a page that was published just now. Publishing doesn't wait for it, and never fails because of it.
export function readPublishedPage(draftId) {
  if (!knowledgeBaseConfigured()) return;
  askForSync({ draftId }).catch(e => console.error('[kb] couldn\'t ask for a sync:', e));
}

// The same for a blog. Every sync looks for new ones itself, so a job that does them needs no word of it.
export function readPublishedBlog() {
  if (!knowledgeBaseConfigured() || config.knowledgeBase.syncedByJob) return;
  syncKnowledgeBase().catch(e => console.error('[kb] sync:', e));
}

// Returns whether this server keeps the knowledge base up to date.
export function startKnowledgeBaseLoop() {
  if (!knowledgeBaseConfigured() || config.knowledgeBase.syncedByJob) return false;
  const run = async () => {
    let wait = EVERY_MS;
    try {
      if ((await syncKnowledgeBase()).busy) wait = WHEN_BUSY_MS;
    } catch (e) {
      console.error('[kb] sync:', e);
    }
    setTimeout(run, wait).unref();
  };
  run();
  return true;
}
