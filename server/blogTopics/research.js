// Looks into one topic: does the steps that aren't done yet, one after the other (steps.js). Each is stored when it's done, so
// nothing is paid for twice. The job at Google does this for the topics of a search (run.js). For a topic that a person adds,
// the app's own server does it right away; if that one is stopped halfway, the job goes on with it.
import { randomUUID } from 'node:crypto';
import { LIMIT_REACHED, jobLimitReached } from '../ai/budget.js';
import { config } from '../config.js';
import { dataForSeoConfigured } from '../integrations/dataForSeo.js';
import { explainError } from '../kb/errors.js';
import { claimTopic, finishTopicStep, getTopicSettings, giveTopicBack, startTopicStep } from '../repositories/blogTopicsRepo.js';
import { isoAfter } from '../utils/time.js';
import { TOPIC_STEPS } from '../../src/config/topics.js';
import { STEP_RUNS } from './steps.js';

// Longer than any step may take: Claude may need 8 minutes for one answer.
const CLAIM_MS = 20 * 60 * 1000;

// When a service can't be reached or an account has no credit, it isn't about this topic, and trying costs nothing.
export const isAboutService = (e) => ['unavailable', 'key'].includes(e.kind);
// Unless it was paid for, or may have been (`paid`). Then it's tried a few times only.
export const countsAsTry = (e) => !isAboutService(e) || !!e.paid;

// Returns 'finished', 'paused' (it's done up to the step `upTo`), 'waiting' (it goes on later), 'failed', or null when someone else
// has the topic. No step starts after `stopAt`, or once the day's limit is reached. `onService(e)` hears when a service that every
// topic needs doesn't work.
export async function researchTopic(blogId, which = {}) {
  const work = await takeTopic(blogId);
  return work ? workOn(blogId, work, which) : null;
}
async function takeTopic(blogId) {
  const run = randomUUID();
  const work = await claimTopic(blogId, { run, until: isoAfter(CLAIM_MS) });
  return work && { ...work, run };
}
async function workOn(blogId, { run, steps, ...work }, { upTo = null, stopAt = Infinity, settings = null, onService = () => {} } = {}) {
  const done = { ...steps };
  let { blog, keyword } = work;
  try {
    const rules = settings || await getTopicSettings();
    for (const { key, doing } of TOPIC_STEPS) {
      if (Object.hasOwn(done, key)) {
        if (key === upTo) break;
        continue;
      }
      const outOfMoney = await jobLimitReached();
      if (outOfMoney || Date.now() >= stopAt) {
        await giveTopicBack(blogId, { run, problem: outOfMoney ? LIMIT_REACHED : null });
        return 'waiting';
      }
      if (!await startTopicStep(blogId, { run, doing, until: isoAfter(CLAIM_MS) })) return null;
      const { result, changes = {}, ...more } = await STEP_RUNS[key]({ blog, keyword, done, settings: rules });
      const version = await finishTopicStep(blogId, { run, step: key, result, version: blog.version, changes, keyword: more.keyword ?? null });
      if (!version) return null;
      // Someone may have changed the blog in the meantime. Then `changes` weren't stored, and the steps go on with what they know.
      if (version !== blog.version) blog = { ...blog, ...changes, version };
      keyword = more.keyword ?? keyword;
      done[key] = result;
      if (key === upTo) break;
    }
    const finished = TOPIC_STEPS.every(({ key }) => Object.hasOwn(done, key));
    await giveTopicBack(blogId, { run, finished });
    return finished ? 'finished' : 'paused';
  } catch (e) {
    if (isAboutService(e)) onService(e);
    await giveTopicBack(blogId, { run, problem: explainError(e, `looking into topic ${blogId}`), counts: countsAsTry(e) });
    return 'failed';
  }
}

// Takes on a topic that a person added, and doesn't wait for the rest: that takes a minute or two. A server without DataForSEO's login
// leaves it to the job, which has that.
export async function startTopicChecks(blogId) {
  if (!config.blogs.topics || !dataForSeoConfigured()) return;
  const failed = (e) => console.error(`[blogs] topic ${blogId} couldn't be looked into:`, e);
  const work = await takeTopic(blogId).catch(failed);
  if (work) workOn(blogId, work).catch(failed);
}
