// Reads the pages that are due (new, edited, or worth another try) into the knowledge base: the text is
// cut into sections, and each section gets its embedding. Progress is saved per document, so a restart
// carries on where it stopped, and a document that fails never stops the others.
//
// One run at a time, and never while the list of documents is being brought up to date (sync.js sees to it).
import crypto from 'node:crypto';
import { EMBEDDING_MODEL, embedTexts } from '../integrations/geminiEmbeddings.js';
import { listDuePages, savePageSections, markPageUnchanged, markPageFailed, recordKbUsage } from '../repositories/kbRepo.js';
import { runWithConcurrencyLimit } from '../utils/concurrency.js';
import { isoAfter } from '../utils/time.js';
import { readBlogText } from './blogPages.js';
import { kbBudgetStatus } from './budget.js';
import { readDocument } from './documents.js';
import { explainError } from './errors.js';
import { recheckSources } from './facts.js';
import { cutIntoSections } from './sections.js';
import { readDraft } from './studioPages.js';

const AT_ONCE = 3;
const PER_ROUND = 20; // the budget is checked once a round
// After a failure: 10 min, 1 h, 6 h, then once a day.
const RETRY_DELAYS_MS = [600, 3600, 21600, 86400].map(s => s * 1000);
// This many documents in a row that Google or Gemini couldn't handle means they're down, not the documents.
const OUTAGE_AFTER = 3;

const hashOf = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');

// Sections of different universities' pages often say the same thing; the title and headings in front tell
// them apart.
const textToEmbed = (title, { heading, text }) => [title, heading, text].filter(Boolean).join('\n\n');

function textOf(page) {
  if (page.blog_id) return readBlogText(page.post_id);
  return page.draft_id ? readDraft(page.draft_id) : readDocument(page.drive_file_id);
}

async function indexPage(page) {
  const text = await textOf(page);
  const contentHash = hashOf(page.title, text);
  if (contentHash === page.content_hash) {
    await markPageUnchanged(page.id);
    return 'unchanged';
  }
  const sections = cutIntoSections(text);
  const { embeddings, inputTokens } = await embedTexts(sections.map(s => textToEmbed(page.title, s)), { taskType: 'RETRIEVAL_DOCUMENT' });
  await recordKbUsage({ step: 'embed', pageId: page.id, model: EMBEDDING_MODEL, inputTokens });
  await savePageSections(page.id, { contentHash, sections: sections.map((s, i) => ({ ...s, embedding: embeddings[i] })) });
  await recheckSources(page.id, text);
  return 'indexed';
}

// Returns { indexed, unchanged, failed, stopped }; `stopped` says why it ended before everything due was
// read (the login, the key, an outage or the budget), and is null when it didn't.
export async function indexDuePages() {
  const result = { indexed: 0, unchanged: 0, failed: 0, stopped: null };
  let outage = 0;

  const run = async (page) => {
    if (result.stopped) return;
    try {
      result[await indexPage(page)]++;
      outage = 0;
    } catch (e) {
      // Nothing to do with this document: it stays due.
      if (['signin', 'key'].includes(e.kind)) {
        result.stopped = e.message;
        return;
      }
      const delay = RETRY_DELAYS_MS[Math.min(page.attempts, RETRY_DELAYS_MS.length - 1)];
      await markPageFailed(page.id, { error: explainError(e, `couldn't index page ${page.id}`), nextAttemptAt: isoAfter(delay) });
      result.failed++;
      outage = e.kind === 'unavailable' ? outage + 1 : 0;
      if (outage >= OUTAGE_AFTER) result.stopped = e.message;
    }
  };

  while (!result.stopped) {
    const { exceeded, budgetUsd } = await kbBudgetStatus();
    if (exceeded) {
      result.stopped = `The knowledge base's spending limit for today ($${budgetUsd.toFixed(2)}) is reached. It carries on tomorrow.`;
      break;
    }
    const pages = await listDuePages(PER_ROUND);
    if (!pages.length) break;
    await runWithConcurrencyLimit(pages, run, AT_ONCE);
  }
  return result;
}
