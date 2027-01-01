// The search for topics, once a month or when someone asks for it: what our competitors' blogs are found with on Google, and
// what people search for around the words that the Admin set. The best ones become topics to approve, each one looked into
// (steps.js). Runs as a part of the job at Google (server/kb/job.js), since it takes many minutes.
//
// Like a draft, a search is cut into steps, and each one is stored when it's done: the next run of the job goes on after the
// last one. Off unless BLOG_TOPICS is set.
import { randomUUID } from 'node:crypto';
import { LIMIT_REACHED, jobLimitReached } from '../ai/budget.js';
import { config } from '../config.js';
import { dataForSeoConfigured, keywordsAround, keywordsOfSite } from '../integrations/dataForSeo.js';
import { explainError } from '../kb/errors.js';
import { currentLists } from '../kb/search.js';
import {
  addFoundTopics, askForSearch, claimSearch, finishSearchStep, getLastSearch, getTopicSettings, giveSearchBack, listKeywordsOfSearch, listOpenTopics,
  listOwnTopics, listTopicsOfSearch, listTopicsSoFar, saveTopicKeywords, startSearchStep, tidyTopicKeywords, updateFoundTopic
} from '../repositories/blogTopicsRepo.js';
import { runWithConcurrencyLimit } from '../utils/concurrency.js';
import { isoAfter } from '../utils/time.js';
import { namesOf } from '../../src/config/universities.js';
import { KEYWORDS_ASKED, MOST_PER_REQUEST } from '../../src/config/topics.js';
import { asTopic, chooseTopics, supportAgain, usable } from './choose.js';
import { countsAsTry, researchTopic } from './research.js';
import { siteSorter } from './sites.js';
import { competitorsOf, keywordStep, keywordsOf, logDataForSeo, whatWeHave } from './steps.js';

const TOPICS_AT_ONCE = 3;
// Longer than one step may take. A step with many topics asks for more time after each of them.
const CLAIM_MS = 30 * 60 * 1000;
// Nothing new starts after this: the drafts and the knowledge base need the job's time, too.
const RUN_MS = 30 * 60 * 1000;
// What other websites are asked for: they write about more than we do.
const ABOUT = ['online', 'distance'];
// A website that Google shows for one topic only tells little about the others.
const LEAST_TOPICS = 2;
// Words with capitals that our own lists may not have.
const WITH_CAPITALS = ['BCA', 'BCom', 'BSc', 'MCom', 'PhD', 'UGC', 'AICTE', 'NAAC', 'EMI', 'NRI', 'CGPA', 'India'];

export const searchLogId = (id) => `topics_${id}`;

// Whether it's time for the monthly search: the newest one was asked for in an earlier month, in India. The first one is always
// a person's.
export function isMonthlyDue(last, { monthly }, now = new Date()) {
  const monthOf = (date) => new Date(date.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 7);
  return monthly && !!last?.finishedAt && monthOf(new Date(last.askedAt)) < monthOf(now);
}

// Thrown when it has to go on in a later run.
class NotNow extends Error {}

// What the steps share: the search's own id, its settings, and a way to say what's being done.
async function doSearch({ id, steps: done }, { run, stopAt }) {
  const settings = await getTopicSettings();
  const logId = searchLogId(id);
  const keepIt = async (doing) => { if (!await startSearchStep(id, { run, doing, until: isoAfter(CLAIM_MS) })) throw new NotNow('another run has it'); };
  const mayGoOn = async () => {
    if (await jobLimitReached()) throw new NotNow(LIMIT_REACHED);
    if (Date.now() >= stopAt) throw new NotNow('');
  };
  // Does a step unless it's done. `doIt` returns what to store about it.
  const step = async (name, doing, doIt) => {
    if (Object.hasOwn(done, name)) return done[name];
    await mayGoOn();
    await keepIt(doing);
    const result = await doIt();
    if (!await finishSearchStep(id, { run, step: name, result })) throw new NotNow('another run has it');
    done[name] = result;
    return result;
  };
  const sortOf = async () => siteSorter(settings, (await currentLists()).universities);

  // What a website's pages are found with. Each request is a step of its own, so that none is paid for twice; the next one only when
  // the one before was full.
  const askSite = async (kind, site, { most, ...which }) => {
    for (let skip = 0; skip < most; skip += MOST_PER_REQUEST) {
      const limit = Math.min(MOST_PER_REQUEST, most - skip);
      const { found } = await step(`${kind}:${site}${skip ? `:${skip}` : ''}`, `Looking at what ${site} is found with`, async () => {
        const { rows, costUsd } = await keywordsOfSite(site, { limit, skip, ...which });
        await logDataForSeo({ logId, part: 'topic_site', asked: site, costUsd });
        await saveTopicKeywords(rows, { searchId: id, site });
        return { found: rows.length };
      });
      if (found < limit) break;
    }
  };
  for (const site of settings.competitors) {
    await askSite('site', site, { most: KEYWORDS_ASKED.competitor, onlyBlog: true });
  }
  for (const seed of settings.seeds) {
    await step(`seed:${seed}`, `Looking at what people search for around "${seed}"`, async () => {
      const { rows, costUsd } = await keywordsAround([seed], { limit: KEYWORDS_ASKED.seed });
      await logDataForSeo({ logId, part: 'topic_seed', asked: seed, costUsd });
      await saveTopicKeywords(rows, { searchId: id });
      return { found: rows.length };
    });
  }

  if (!Object.hasOwn(done, 'choose')) {
    await mayGoOn();
    await keepIt('Choosing the best topics');
    const [rows, have, soFar, kindOf, lists] = await Promise.all([listKeywordsOfSearch(id), whatWeHave(), listTopicsSoFar(), sortOf(), currentLists()]);
    const good = usable(rows, { relevanceOf: have.relevanceOf, sites: settings.competitors });
    const chosen = chooseTopics(good, {
      have, soFar, weights: settings.weights, most: settings.topicsPerSearch, countOf: ({ sites }) => Object.keys(sites).filter(kindOf).length
    });
    // "MSc" and "NMIMS", the way the lists write them.
    const listed = [...lists.programs.map(p => p.program), ...lists.universities.flatMap(namesOf)].flatMap(name => (name || '').match(/\b(?:[A-Z]{2,}|MSc)\b/g) || []);
    const names = new Map([...listed, ...WITH_CAPITALS].map(name => [name.toLowerCase(), name]));
    const topics = chosen.map(({ primary, others }) => {
      const numbers = keywordStep(primary, others);
      return { topic: asTopic(primary.keyword, names), numbers, keywords: keywordsOf(numbers) };
    });
    const result = { keywords: rows.length, usable: good.length, topics: topics.length };
    if (!await addFoundTopics(id, { run, topics, result })) throw new NotNow('another run has it');
    done.choose = result;
  }

  // Looks into the topics up to a step. One topic's own problem doesn't stop the others. When a service doesn't work, none of
  // them can go on.
  const lookInto = async (doing, upTo) => {
    let service = null;
    const ids = await listOpenTopics(id);
    let ready = 0;
    const did = await runWithConcurrencyLimit(ids, async (blogId) => {
      if (service || Date.now() >= stopAt) return 'waiting';
      await keepIt(`${doing}: ${ready} of ${ids.length}`);
      const how = await researchTopic(blogId, { upTo, stopAt, settings, onService: (e) => { service = e; } });
      ready += 1;
      return how;
    }, TOPICS_AT_ONCE);
    if (service) throw service;
    if (did.includes('waiting')) await mayGoOn();
    return did;
  };
  if (!Object.hasOwn(done, 'sort')) {
    await lookInto('Looking at Google for each topic', 'google');
    // Websites that are at the top for several of the topics are competitors as well: what else are they found with?
    const topics = await listTopicsOfSearch(id);
    const often = new Map();
    for (const { steps } of topics) for (const { site, named } of steps.google?.competitors || []) if (!named) often.set(site, (often.get(site) || 0) + 1);
    const others = [...often].filter(([, times]) => times >= LEAST_TOPICS).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, KEYWORDS_ASKED.otherSites).map(([site]) => site);
    const sites = settings.otherSites ? (await step('others', 'Choosing the other websites to look at', async () => ({ sites: others }))).sites : [];
    for (const site of sites) await askSite('other', site, { most: KEYWORDS_ASKED.otherSite, about: ABOUT });
    await step('sort', 'Adding what the other websites are found with', async () => {
      const [rows, have, { universities }] = await Promise.all([listKeywordsOfSearch(id), whatWeHave(), currentLists()]);
      const good = usable(rows, { relevanceOf: have.relevanceOf, sites: [...settings.competitors, ...sites] });
      const ready = (await listTopicsOfSearch(id)).filter(({ steps }) => steps.google);
      const support = supportAgain(ready.map(topic => ({ id: topic.id, ...topic.steps.keywords })), good, have.known);
      const seenFor = new Map(rows.map(row => [row.keyword, row.sites]));
      for (const { id: blogId, version, steps: { keywords, google } } of ready) {
        const numbers = { ...keywordStep(keywords.primary, support.get(blogId)), lookedAt: keywords.lookedAt };
        const competitors = competitorsOf({ results: google.searches[0]?.results || [], seen: seenFor.get(keywords.primary.keyword) || {}, settings, universities });
        await updateFoundTopic(blogId, { version, keywords: keywordsOf(numbers), steps: { keywords: numbers, google: { ...google, competitors } } });
      }
      return { keywords: rows.length };
    });
  }
  const did = await lookInto('Deciding on the topics and finding angles', null);
  // The ones with a problem of their own are tried again in the next runs, a few times.
  if (did.includes('failed') && (await listOpenTopics(id)).length) throw new NotNow('');
  await tidyTopicKeywords();
  return did.filter(how => how === 'finished').length;
}

// Returns what to write in the job's log, '' when there was nothing to do. `runMs` is for the tests.
export async function findTopics({ runMs = RUN_MS } = {}) {
  if (!config.blogs.topics || !dataForSeoConfigured()) return '';
  const stopAt = Date.now() + runMs;
  // People wait for the topics that they had checked, so those come first: the ones that the app's server couldn't finish.
  const own = await listOwnTopics();
  const did = await runWithConcurrencyLimit(own, id => researchTopic(id, { stopAt }), TOPICS_AT_ONCE);
  const log = did.filter(Boolean).length ? [`Topics for people, looked into: ${did.filter(how => how === 'finished').length} of ${did.length}.`] : [];

  const [last, settings] = await Promise.all([getLastSearch(), getTopicSettings()]);
  if (isMonthlyDue(last, settings)) await askForSearch(null);
  const run = randomUUID();
  const search = await claimSearch({ run, until: isoAfter(CLAIM_MS) });
  if (!search) return log.join(' ');
  try {
    await doSearch(search, { run, stopAt });
    await giveSearchBack(search.id, { run, finished: true });
    log.push('The search for topics is finished.');
  } catch (e) {
    const later = e instanceof NotNow;
    const problem = later ? (e.message === LIMIT_REACHED ? LIMIT_REACHED : null) : explainError(e, 'the search for topics');
    await giveSearchBack(search.id, { run, problem, counts: !later && countsAsTry(e) });
    log.push(later ? 'The search for topics goes on at a later run.' : `The search for topics has a problem: ${problem}`);
  }
  return log.join(' ');
}
