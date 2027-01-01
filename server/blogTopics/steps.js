// What's found out about one topic, step by step (TOPIC_STEPS in src/config/topics.js): its keywords with their numbers, who is at
// the top of Google, which of our pages are close, whether it's worth writing, and three angles. The same for a topic that a
// person added and for one that the monthly search found, which comes with its keywords.
import { findAngles } from '../ai/blogAngles.js';
import { DATAFORSEO } from '../ai/pricing.js';
import { lookAtGoogle, typicalLength } from '../blogDrafting/google.js';
import { keywordsAround, keywordsWith } from '../integrations/dataForSeo.js';
import { DECISION_MODEL, decide } from '../integrations/geminiDecisions.js';
import { currentLists, pagesAlike } from '../kb/search.js';
import { universitiesIn } from '../kb/tagging.js';
import { blogLogId } from '../repositories/blogsRepo.js';
import { findStoredKeywords, listBlogsOnTheirWay, sitesOfKeyword } from '../repositories/blogTopicsRepo.js';
import { insertGenerationLog } from '../repositories/generationLogsRepo.js';
import { getPageSummaries, listPagesToCompare } from '../repositories/kbRepo.js';
import { INTENTS, KEYWORDS_ASKED, asSearch, verdictOf } from '../../src/config/topics.js';
import { supporting, withWords } from './clusters.js';
import { compareWithPages, fitOf, relevanceOf, scoreOf } from './score.js';
import { siteSorter } from './sites.js';
import { comparison, keywordKey } from './words.js';

const PAGES_ALIKE = 10;
// A keyword found for a topic without one has to be at least this close to its words.
const CLOSE_ENOUGH = 0.5;

// Our pages with their main keywords change a few times a day, and there are more than a thousand.
const PAGES_TTL_MS = 5 * 60 * 1000;
let pagesCache = null;
export function __forgetPagesForTests() { pagesCache = null; }
async function ourPages() {
  if (!pagesCache || Date.now() - pagesCache.at > PAGES_TTL_MS) {
    const [pages, lists] = await Promise.all([listPagesToCompare(), currentLists()]);
    const known = comparison(pages.map(page => page.keyword), (text) => universitiesIn(text, lists.universities));
    pagesCache = { at: Date.now(), pages: withKeys(pages, known), known };
  }
  return pagesCache;
}
const withKeys = (pages, known) => pages.map(page => ({ ...page, ...known.read(page.keyword), key: keywordKey(page.keyword) }));

// What a topic is compared with: { pages, known, relevanceOf(keyword) }, `pages` being ours and the blogs on their way.
export async function whatWeHave(exceptBlogId = null) {
  const [{ pages, known }, onTheirWay, lists] = await Promise.all([ourPages(), listBlogsOnTheirWay(exceptBlogId), currentLists()]);
  const programs = [...new Set(lists.programs.map(p => p.program))];
  return {
    pages: [...pages, ...withKeys(onTheirWay.map(blog => ({ ...blog, id: -blog.blogId })), known)], known,
    relevanceOf: (keyword) => relevanceOf(keyword, { programs, namesUniversity: universitiesIn(keyword, lists.universities).ids.length > 0 })
  };
}

export async function logDataForSeo({ logId, part, asked, costUsd }) {
  if (!(costUsd > 0)) return;
  await insertGenerationLog({
    draftId: logId, pageType: 'automated_blog', fieldKey: part, attemptNumber: 1, model: DATAFORSEO,
    prompt: asked, factsJson: '[]', styleVersion: '', output: '', outputTokens: Math.round(costUsd * 1_000_000)
  });
}

const primaryOf = (blog) => blog.keywords.find(k => k.role === 'primary')?.keyword || '';

// ---------------------------------------------------------------- the keywords

const numbers = ({ keyword, volume = null, difficulty = null, intent = null }) => ({ keyword, volume, difficulty, intent });
// The first step's result, from a topic's keywords with their numbers. `others` have a role.
export const keywordStep = (primary, others) => ({
  primary: numbers(primary), others: others.map(row => ({ ...numbers(row), role: row.role })), lookedAt: new Date().toISOString()
});
// The same as a blog has its keywords.
export const keywordsOf = ({ primary, others }) => [{ keyword: primary.keyword, role: 'primary' }, ...others.map(({ keyword, role }) => ({ keyword, role }))];

async function findKeywords({ blog, done }) {
  const typed = asSearch(primaryOf(blog));
  const asked = typed || asSearch(blog.topic);
  let costUsd = 0;
  let exact, around;
  try {
    exact = await keywordsWith(asked, { limit: KEYWORDS_ASKED.ownWith });
    costUsd += exact.costUsd;
    around = await keywordsAround([asked], { limit: KEYWORDS_ASKED.ownAround });
    costUsd += around.costUsd;
  } catch (e) {
    // The first answer is lost, and was paid for.
    if (costUsd) e.paid = true;
    throw e;
  } finally {
    await logDataForSeo({ logId: blogLogId(blog.id), part: 'topic_keywords', asked, costUsd });
  }
  const { known } = await ourPages();
  const wanted = known.read(asked);
  const telling = wanted.words.map(word => word.replace(/^(after|before):/, '')).sort((a, b) => known.weightOf(b) - known.weightOf(a)).slice(0, 2);
  // What the monthly searches have seen costs nothing.
  const stored = telling.length ? await findStoredKeywords(telling) : [];
  const rows = withWords([...new Map([...stored, ...around.rows, ...exact.rows, ...(exact.own ? [exact.own] : [])].map(row => [row.keyword, row])).values()], known);
  const own = rows.find(row => row.keyword === asked);
  const closest = () => rows.filter(row => row.volume).map(row => ({ row, alike: known.overlap(wanted, row) })).filter(({ alike }) => alike >= CLOSE_ENOUGH)
    .sort((a, b) => b.alike - a.alike || b.row.volume - a.row.volume)[0]?.row;
  // A person's own keyword stays. Without one it's the keyword people really use for this, if there's any.
  const picked = (typed || own?.volume ? own : closest()) || { keyword: asked };
  const primary = { ...picked, ...known.read(picked.keyword) };
  const result = keywordStep(primary, supporting(primary, rows.filter(row => row.volume), known));
  // Keywords that the person typed besides the main one stay, too. What an earlier check filled in makes room for the new ones.
  const filled = done.filled || [];
  const more = blog.keywords.filter(k => k.role !== 'primary' && !filled.includes(k.keyword));
  if (more.length && !filled.length) return { result: { ...result, kept: true }, keyword: primary.keyword };
  const found = keywordsOf(result);
  return { result, keyword: primary.keyword, changes: { keywords: [...found, ...more.filter(k => !found.some(f => f.keyword === k.keyword))] } };
}

// ---------------------------------------------------------------- Google and the competitors

// Who ranks for a topic: [{ site, named, position, url }], the best position first. `results`: Google's top 10. `seen`: where the
// monthly searches saw websites for the same keyword, also below the top 10. `settings` says who counts (sites.js).
export function competitorsOf({ results, seen, settings, universities }) {
  const sortOf = siteSorter(settings, universities);
  const found = new Map();
  const add = (site, position, url) => {
    const kind = sortOf(site);
    if (!kind) return;
    // A competitor is known by its name in the settings: "blog.site.com" is site.com.
    const name = (kind === 'named' && settings.competitors.find(known => site === known || site.endsWith(`.${known}`))) || site;
    const before = found.get(name);
    if (!before || (position ?? 100) < (before.position ?? 100)) found.set(name, { site: name, named: kind === 'named', position, url });
  };
  results.forEach(({ site, position, url }) => add(site.toLowerCase(), position, url));
  for (const [site, { position, url }] of Object.entries(seen)) if (!found.has(site)) add(site, position, url);
  return [...found.values()].sort((a, b) => (a.position ?? 100) - (b.position ?? 100));
}

async function lookAtTopic({ blog, keyword, settings }) {
  const google = await lookAtGoogle({ id: blog.id, keywords: [{ keyword, role: 'primary' }] });
  const [seen, { universities }] = await Promise.all([sitesOfKeyword(keyword), currentLists()]);
  return { result: { ...google, length: typicalLength(google.pages), competitors: competitorsOf({ results: google.searches[0]?.results || [], seen, settings, universities }) } };
}

// ---------------------------------------------------------------- our own pages and the score

async function compareTopic({ blog, keyword, done, settings }) {
  const have = await whatWeHave(blog.id);
  const alike = await pagesAlike(`${blog.topic}\n${keyword}`, PAGES_ALIKE);
  const { closest, overlap, taken } = compareWithPages(keyword, { pages: have.pages, alike, known: have.known });
  const byId = new Map(have.pages.map(page => [page.id, page]));
  const { volume, difficulty } = done.keywords.primary;
  const competitors = done.google.competitors.length;
  const relevance = have.relevanceOf(keyword);
  const { score, parts } = scoreOf({ volume, difficulty, competitors, fit: fitOf({ relevance, overlap, taken }) }, settings.weights);
  return {
    result: {
      closest: closest.map(({ id, overlap: share, same }) => {
        const { title, type, live, url = null, driveFileId = null, blogId = null, keyword: itsKeyword } = byId.get(id);
        return { id, title, type, live, url, driveFileId, blogId, keyword: itsKeyword, overlap: share, same };
      }),
      overlap: Math.round(overlap * 100), taken, score, parts
    }
  };
}

// ---------------------------------------------------------------- the decision

// The spec's question.
const QUESTION = 'Is this worth writing for DegreeBaba\'s audience of working professionals aged 25 to 38 considering online degrees, given our existing pages?';
const YES = 'People in this audience search for it, a blog can really help them, and none of our existing pages answers it already.';
const NO = 'One of our existing pages answers it already, this audience has little use for it, or hardly anyone searches for it.';

const count = (n) => (n == null ? 'not known' : n.toLocaleString('en-IN'));
async function pagesInWords({ closest }) {
  const summaries = await getPageSummaries(closest.filter(page => page.id > 0).map(page => page.id));
  return closest.map(page => ({ title: page.title, type: page.type, main_keyword: page.keyword, same_main_keyword: page.same, summary: summaries.get(page.id) || '' }));
}

async function decideTopic({ blog, done }) {
  const { keywords: { primary, others }, google, pages } = done;
  const input = [
    `Topic: ${blog.topic}`, ...(blog.reason ? [`Why, in the words of the person who suggests it: ${blog.reason}`] : []),
    `Main keyword: ${primary.keyword}`, `Searches a month in India: ${count(primary.volume)}`, `Difficulty to get to the top of Google, 0 to 100: ${count(primary.difficulty)}`,
    `What people want who search for it: ${primary.intent || 'not known'}`,
    `Other keywords: ${others.map(k => `${k.keyword} (${count(k.volume)})`).join(', ') || 'none'}`,
    `Competitors that Google shows for it: ${google.competitors.map(c => `${c.site}${c.position ? ` at position ${c.position}` : ''}`).join(', ') || 'none'}`,
    `Our score for it, 0 to 100: ${pages.score}`, '', 'Our existing pages that are closest to it:',
    ...(await pagesInWords(pages)).map((page, i) => `${i + 1}. ${page.title} (${page.type} page). Main keyword: ${page.main_keyword}${page.same_main_keyword ? ', the same as this topic\'s' : ''}. ${page.summary}`)
  ].join('\n');
  const { probability, confidence, inputTokens } = await decide(input, QUESTION, { yes: YES, no: NO });
  await insertGenerationLog({
    draftId: blogLogId(blog.id), pageType: 'automated_blog', fieldKey: 'topic_decision', attemptNumber: 1, model: DECISION_MODEL,
    prompt: input, factsJson: '[]', styleVersion: '', output: JSON.stringify({ probability, confidence }), inputTokens
  });
  return { result: { probability, confidence } };
}

// ---------------------------------------------------------------- the angles

async function writeAngles({ blog, done, settings }) {
  const { keywords: { primary, others }, google, pages, decision } = done;
  // Nobody pays for angles that won't be used. The Senior can still write one and approve the topic.
  if (verdictOf({ probability: decision.probability, taken: pages.taken }, settings.threshold) === 'skip') return { result: { angles: [], mostCover: [], gap: '', reason: '' } };
  const byPerson = blog.created_by_user_id != null;
  const { topic, ...found } = await findAngles({
    blog, byPerson, google, pages: await pagesInWords(pages),
    about: {
      topic: blog.topic, ...(blog.reason ? { why_a_person_suggests_it: blog.reason } : {}), main_keyword: primary.keyword, other_keywords: others.map(k => k.keyword),
      searches_a_month: primary.volume, difficulty: primary.difficulty, people_want_to: INTENTS[primary.intent] || null,
      competitors_ranking: google.competitors.length, score: pages.score, likely_worth_writing: `${Math.round(decision.probability * 100)}%`
    }
  });
  return { result: found, changes: !byPerson && topic ? { topic } : {} };
}

// Each gets { blog, keyword, done, settings } and returns { result, keyword, changes }: what it found, the main keyword if it
// chose one, and what it fills in in the blog.
export const STEP_RUNS = { keywords: findKeywords, google: lookAtTopic, pages: compareTopic, decision: decideTopic, angles: writeAngles };
