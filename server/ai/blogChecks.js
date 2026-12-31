// Runs a check of an automated blog that a person asked for: the fact check, or the search for links.
import { explainError } from '../kb/errors.js';
import { finishCheck, startCheck } from '../repositories/blogChecksRepo.js';
import { isoAfter } from '../utils/time.js';

// Longer than any request may take (blogClaude.js).
const CHECK_MS = 15 * 60 * 1000;

// Starts `check` and doesn't wait for it: it can take longer than the live app's web host waits for an answer. What it
// gives is stored as the blog's newest check of this `kind`. When one is already under way, that one goes on.
export async function checkInBackground(blog, kind, check) {
  const until = isoAfter(CHECK_MS);
  if (!await startCheck(blog.id, kind, until)) return;
  check({ blog })
    .then(result => ({ result }), e => ({ problem: explainError(e, `check '${kind}' of blog ${blog.id}`) }))
    .then(outcome => finishCheck(blog.id, kind, { until, textKey: blog.text_key, ...outcome }))
    .catch(e => console.error(`[blogs] the check '${kind}' of blog ${blog.id} couldn't be stored:`, e));
}
