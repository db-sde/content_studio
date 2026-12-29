// The knowledge base's sync as a program that runs once and ends. Google's Cloud Run starts it every 15 minutes, so
// that nothing has to stay awake for it. See cloud/kb-sync/README.md.
import { runSyncJob } from './kb/job.js';

try {
  console.log(`[job] ${await runSyncJob()}`);
  process.exit(0); // the database connections would keep it running
} catch (e) {
  console.error('[job] couldn\'t sync:', e);
  process.exit(1);
}
