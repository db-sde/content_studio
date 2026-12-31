// Writes the drafts of the blogs whose topic is approved. Runs as a part of the job at Google (server/kb/job.js), since
// a draft takes minutes and the app's own server goes to sleep.
//
// The work is cut into steps (steps.js), and each one is stored when it's done. So a blog can stop anywhere - an error,
// today's AI limit, the job being ended - and the next run goes on after the last finished step. No step is paid for
// twice, and only one run at a time has a blog. Off unless BLOG_DRAFTING is set.
import { randomUUID } from 'node:crypto';
import { getAiBudgetStatus } from '../ai/budget.js';
import { config } from '../config.js';
import { explainError } from '../kb/errors.js';
import {
  claimBlogToDraft, finishStage, finishStep, giveBack, listBlogsToDraft, saveStoppedProblem, startStep
} from '../repositories/blogDraftingRepo.js';
import { runWithConcurrencyLimit } from '../utils/concurrency.js';
import { isoAfter } from '../utils/time.js';
import { DRAFTING } from './steps.js';

const AT_ONCE = 2;
// A run that was ended from outside has a blog for no longer than this. No single step may take as long.
const CLAIM_MS = 30 * 60 * 1000;
// No new step starts after this. The job itself may run for 2 hours, and the knowledge base comes after the blogs.
const RUN_MS = 60 * 60 * 1000;
// The drafts stop at this part of the day's AI limit, so that they can't use up what the writers need.
const SHARE_OF_LIMIT = 0.8;

const LIMIT_REACHED = 'Today\'s limit for AI costs is reached. A new day starts at 5:30 AM.';
const STOPPED_HALFWAY = 'Content Studio was stopped several times while it worked on this blog.';

async function limitReached() {
  const { capped, spentUsd, budgetUsd } = await getAiBudgetStatus();
  return capped && spentUsd >= budgetUsd * SHARE_OF_LIMIT;
}

// Does all it can for one blog. Returns 'finished', 'failed', 'waiting' (it goes on in a later run), or null when another
// run or a person has it.
async function draftBlog(id, { drafting, stopAt }) {
  if (Date.now() >= stopAt || await limitReached()) return 'waiting';
  const run = randomUUID();
  const work = await claimBlogToDraft(id, { run, until: isoAfter(CLAIM_MS) });
  if (!work) return null;
  const { round, done } = work;
  let { blog } = work;
  try {
    for (const { stage, next, steps, changes, checks = () => ({}) } of drafting) {
      if (blog.stage !== stage) continue;
      const nextStep = () => steps({ blog, done }).find(step => !Object.hasOwn(done, step.name));
      for (let step = nextStep(); step; step = nextStep()) {
        const outOfMoney = await limitReached();
        if (outOfMoney || Date.now() >= stopAt) {
          await giveBack(id, { run, problem: outOfMoney ? LIMIT_REACHED : null });
          return 'waiting';
        }
        if (!await startStep(id, { run, doing: step.doing, until: isoAfter(CLAIM_MS) })) return null;
        const result = await step.run();
        if (!await finishStep(id, { run, round, step: step.name, result })) return null;
        done[step.name] = result;
      }
      const finish = async () => {
        const changed = await changes({ blog, done });
        return { changed, version: await finishStage(id, { run, version: blog.version, from: stage, to: next, changes: changed, checks: checks({ done }) }) };
      };
      // Another blog may have taken the same web address a moment ago (23505): asked again, `changes` finds a free one.
      const { changed, version } = await finish().catch((e) => {
        if (e.code !== '23505') throw e;
        return finish();
      });
      if (!version) return null;
      blog = { ...blog, ...changed, stage: next, version };
    }
    await giveBack(id, { run });
    return 'finished';
  } catch (e) {
    // When Claude, Gemini, DataForSEO or Copyscape can't be reached, or an account has no credit, it isn't about this blog,
    // and trying costs nothing: it goes on by itself once they work again.
    const counts = !['unavailable', 'key'].includes(e.kind);
    await giveBack(id, { run, problem: explainError(e, `drafting blog ${id}`), counts });
    return 'failed';
  }
}

// Returns { finished, log }: how many drafts are ready now, and what to write in the job's log ('' when there was
// nothing to do). `drafting` and `runMs` are for the tests.
export async function draftBlogs({ drafting = DRAFTING, runMs = RUN_MS } = {}) {
  if (!config.blogs.drafting || !drafting.length) return { finished: 0, log: '' };
  await saveStoppedProblem(STOPPED_HALFWAY);
  const stopAt = Date.now() + runMs;
  const did = await runWithConcurrencyLimit(await listBlogsToDraft(), id => draftBlog(id, { drafting, stopAt }), AT_ONCE);
  const count = (what) => did.filter(d => d === what).length;
  return {
    finished: count('finished'),
    log: [
      [count('finished'), 'drafted'], [count('failed'), 'not drafted, with a problem'], [count('waiting'), 'waiting for a later run']
    ].filter(([n]) => n).map(([n, what]) => `Blogs ${what}: ${n}.`).join(' ')
  };
}
