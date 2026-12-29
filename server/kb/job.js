// One sync of the knowledge base, for the job at Google that runs it (server/job.js, cloud/kb-sync/README.md).
import { getPool } from '../db/pgPool.js';
import { listPendingMigrations } from '../db/migrate.js';
import { knowledgeBaseConfigured } from './documents.js';
import { syncKnowledgeBase } from './sync.js';

// Returns what to write in the job's log. A sync that had a problem isn't an error here: the Admin's screen shows it,
// and the next run tries again.
export async function runSyncJob() {
  if (!knowledgeBaseConfigured()) throw new Error('The knowledge base is off - set KB_SHEET_ID, KB_FOLDERS and GEMINI_API_KEY for the job.');
  // The app changes the database when its new version starts. If the job did it at the same moment, the app's start
  // could fail, so a job that's ahead of the app waits.
  const pending = await listPendingMigrations(getPool());
  if (pending.length) return `The app hasn't made the database ready for this version yet (${pending.join(', ')}). Trying again at the next run.`;
  const { busy, problem } = await syncKnowledgeBase();
  if (busy) return 'Another sync is still running.';
  return problem ? `Synced, with a problem: ${problem}` : 'Synced.';
}
