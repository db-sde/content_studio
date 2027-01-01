import { Router } from 'express';
import { requireAiBudget } from '../ai/budget.js';
import { usdToInr } from '../ai/pricing.js';
import { topicPage, topicState } from '../blogTopics/page.js';
import { startTopicChecks } from '../blogTopics/research.js';
import { config } from '../config.js';
import { requireRole } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { addCompetitor, askForSearch, getLastSearch, getTopic, getTopicSettings, listTopics, saveTopicSettings, startTopic, tryTopicAgain } from '../repositories/blogTopicsRepo.js';
import { getBlog } from '../repositories/blogsRepo.js';
import { isOwnPage } from '../../src/config/blogs.js';
import { SCORE_PARTS, TOPIC_LIMITS, searchPriceUsd, siteName } from '../../src/config/topics.js';

// Finding topics for the automated blogs (src/blogs/TopicsTab.jsx): the list of suggestions, the monthly search and its
// settings, and the checks of one topic. What the blog itself has - topic, keywords, angle - is saved like any blog (blogs.js).
export const blogTopicsRouter = Router();
const editorsOnly = requireRole('senior', 'admin');
const adminOnly = requireRole('admin');

function fail(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}
const whenOn = (req, res, next) => next(config.blogs.topics ? undefined : fail(409, 'Content Studio\'s search for topics is switched off at the moment.'));

// The list. The browser asks for it every minute.
blogTopicsRouter.get('/', editorsOnly, asyncRoute(async (req, res) => {
  const [topics, search, settings] = await Promise.all([listTopics(), getLastSearch(), getTopicSettings()]);
  const { competitors, seeds, topicsPerSearch, monthly } = settings;
  res.json({ ...topicState(settings), topics, search, looksAt: { competitors, seeds, topicsPerSearch, monthly }, priceInr: Math.round(usdToInr(searchPriceUsd(settings))) });
}));

// "Find topics now". The job at Google does it from its next run on.
blogTopicsRouter.post(
  '/searches',
  editorsOnly,
  whenOn,
  rateLimit({ windowMs: 5 * 60 * 1000, max: 5, keyFn: (req) => req.currentUser.id }),
  asyncRoute(async (req, res) => {
    const { competitors, seeds } = await getTopicSettings();
    if (!competitors.length && !seeds.length) throw fail(409, 'There\'s nothing to look at yet. The Admin adds competitors, or words to look for, in the Settings tab.');
    // Someone else may have asked a moment ago: then it's what this person wanted, too.
    await askForSearch(req.currentUser.id);
    res.status(202).json({ search: await getLastSearch() });
  })
);

const settingsPage = async () => ({ ...await getTopicSettings(), on: config.blogs.topics, inrPerUsd: config.usdToInrRate });
blogTopicsRouter.get('/settings', adminOnly, asyncRoute(async (req, res) => {
  res.json({ settings: await settingsPage() });
}));

const whole = (value, name, from, to) => {
  if (!Number.isInteger(value) || value < from || value > to) throw fail(400, `${name} has to be a whole number from ${from} to ${to}.`);
  return value;
};
const yesOrNo = (value, name) => {
  if (typeof value !== 'boolean') throw fail(400, `${name} must be true or false`);
  return value;
};
// Each entry once, in order. `read` gives '' for one that isn't right.
function readList(value, { most, name, read }) {
  if (!Array.isArray(value)) throw fail(400, `${name} must be a list`);
  const entries = value.map((entry) => {
    const text = String(entry ?? '').trim();
    const good = text && read(text);
    if (text && !good) throw fail(400, `“${text.slice(0, 60)}” can't be used in ${name}.`);
    return good;
  }).filter(Boolean);
  const list = [...new Set(entries)];
  if (list.length > most) throw fail(400, `${name}: at most ${most}.`);
  return list;
}
// A competitor is one website: "college.in", not ".in" and not ours.
const readSite = (text) => {
  const site = siteName(text);
  return site.startsWith('.') || isOwnPage(`https://${site}`) ? '' : site;
};
const readSeed = (text) => {
  const seed = text.toLowerCase().replace(/\s+/g, ' ');
  return seed.length <= 80 && seed.split(' ').length <= 10 && /^[\p{L}\p{N}+&.' -]+$/u.test(seed) ? seed : '';
};

blogTopicsRouter.put('/settings', adminOnly, asyncRoute(async (req, res) => {
  const { competitors, seeds, otherSites, ignored, weights, threshold, topicsPerSearch, monthly } = Object(req.body);
  const counts = Object.fromEntries(SCORE_PARTS.map(({ key, name }) => [key, whole(weights?.[key], `The weight of "${name}"`, 0, 100)]));
  if (!Object.values(counts).some(Boolean)) throw fail(400, 'At least one part of the score has to count.');
  await saveTopicSettings({
    competitors: readList(competitors, { most: TOPIC_LIMITS.competitors, name: 'Competitors', read: readSite }),
    seeds: readList(seeds, { most: TOPIC_LIMITS.seeds, name: 'Words to look for', read: readSeed }),
    otherSites: yesOrNo(otherSites, 'otherSites'),
    ignored: readList(ignored, { most: TOPIC_LIMITS.ignored, name: 'Websites that never count', read: siteName }),
    weights: counts,
    threshold: whole(threshold, 'The line for "Worth writing"', ...TOPIC_LIMITS.threshold),
    topicsPerSearch: whole(topicsPerSearch, 'The number of topics', 1, TOPIC_LIMITS.topicsPerSearch),
    monthly: yesOrNo(monthly, 'monthly')
  }, req.currentUser.id);
  res.json({ settings: await settingsPage() });
}));

// "Add to competitors", next to a website on a topic's page.
blogTopicsRouter.post('/competitors', adminOnly, asyncRoute(async (req, res) => {
  const site = readSite(String(req.body?.site ?? ''));
  if (!site) throw fail(400, 'This isn\'t a website that can be a competitor.');
  if (!await addCompetitor(site, req.currentUser.id)) throw fail(409, `There are ${TOPIC_LIMITS.competitors} competitors already. Take one off the list in the Settings tab first.`);
  res.json({ site });
}));

async function loadTopic(id) {
  const blog = /^\d{1,9}$/.test(id) ? await getBlog(Number(id)) : null;
  if (!blog) throw fail(404, 'This topic isn\'t here any more.');
  return blog;
}
// Asked every few seconds while the topic is being looked into.
blogTopicsRouter.get('/:id', editorsOnly, asyncRoute(async (req, res) => {
  res.json(await topicPage((await loadTopic(req.params.id)).id));
}));

// "Check this topic", "Check again" and "Try again". It goes on after this has answered. One that stopped halfway goes on where
// it was; `fresh` starts from the beginning, for another keyword.
blogTopicsRouter.post(
  '/:id/check',
  editorsOnly,
  whenOn,
  rateLimit({ windowMs: 5 * 60 * 1000, max: 10, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  asyncRoute(async (req, res) => {
    const blog = await loadTopic(req.params.id);
    if (blog.stage !== 'topic_suggested') throw fail(409, 'This topic is decided already.');
    const before = await getTopic(blog.id);
    if (!before || before.finishedAt || req.body?.fresh === true) await startTopic(blog.id, '');
    else await tryTopicAgain(blog.id);
    await startTopicChecks(blog.id);
    res.status(202).json(await topicPage(blog.id));
  })
);
