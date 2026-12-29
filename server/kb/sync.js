// Keeps the knowledge base up to date by itself. Every 15 minutes it asks Google Drive whether anything changed,
// and reads the documents that did. Once a day it compares everything, in case Drive left a change out, along
// with the pages made in Content Studio and which pages are live. A page published from here is read right away.
//
// A run has several parts, and one that goes wrong doesn't stop the others: what it was is shown to the Admin,
// and the next run tries again.
import crypto from 'node:crypto';
import { countChanges, getChangesToken } from '../integrations/googleDrive.js';
import { takeSyncLease, renewSyncLease, endSync, saveDriveCheck, retryFailedPages } from '../repositories/kbRepo.js';
import { isoAfter } from '../utils/time.js';
import { knowledgeBaseConfigured, syncDocumentList } from './documents.js';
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
let fullWanted = false;
const published = new Set(); // drafts that went live since the last run

// Null when Drive no longer takes the token: then everything has to be compared.
async function changesSince(pageToken) {
  try {
    return await countChanges(pageToken);
  } catch (e) {
    if (!['refused', 'missing'].includes(e.kind)) throw e;
    return null;
  }
}

// The token is from before the documents are listed, so a change made meanwhile is seen next time.
async function checkDrive(pageToken) {
  const changes = pageToken && await changesSince(pageToken);
  if (changes?.count === 0) return saveDriveCheck(changes);
  const next = changes?.pageToken || await getChangesToken();
  const { lockedFolders, leftOut } = await syncDocumentList();
  return saveDriveCheck({ pageToken: next, listProblems: { lockedFolders, leftOut: leftOut.slice(0, SHOWN_ROWS) } });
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
    const retry = fullWanted;
    const full = fullWanted || !state.lastFullCheckAt || state.lastFullCheckAt < isoAfter(-FULL_CHECK_EVERY_MS);
    const justPublished = [...published];
    fullWanted = false;
    published.clear();

    await part('checking Google Drive', () => checkDrive(full ? null : state.pageToken));
    for (const draftId of full ? [null] : justPublished) {
      await part('reading the pages made in Content Studio', () => syncStudioPages(draftId));
      await part('checking which pages are live', () => updateLivePages(draftId));
    }
    fullCheckDone = full && !problems.size;

    if (retry) await part('trying failed pages again', retryFailedPages);
    await part('reading pages', indexDuePages);
    await part('reading facts', updateFacts);
  } finally {
    clearInterval(renewal);
    await endSync(thisServer, { problem: [...problems].join(' ') || null, fullCheckDone });
  }
  return { busy: false, problem: [...problems].join(' ') || null };
}

// Brings the knowledge base up to date. `full`: compare everything, and try the pages that failed again. Asked
// for while a sync is under way, it runs once more after that one. Returns { busy, problem }: `busy` when
// another server is at it.
export function syncKnowledgeBase({ full = false } = {}) {
  fullWanted ||= full;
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

// The same, without waiting for it.
export function startSync(options) {
  syncKnowledgeBase(options).catch(e => console.error('[kb] sync:', e));
}

// Takes in a page that was published just now. Publishing doesn't wait for it, and never fails because of it.
export function readPublishedPage(draftId) {
  if (!knowledgeBaseConfigured()) return;
  published.add(draftId);
  startSync();
}

// Returns whether the knowledge base is on.
export function startKnowledgeBaseLoop() {
  if (!knowledgeBaseConfigured()) return false;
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
