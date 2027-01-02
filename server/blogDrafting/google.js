// What Google shows for a blog's keywords, before Claude makes the outline: which pages are at the top, what they cover,
// how long they are, and what else people ask. It says what readers look for. What can be taken over from such pages is
// looked up apart, with its source (web.js).
import { insertGenerationLog } from '../repositories/generationLogsRepo.js';
import { blogLogId } from '../repositories/blogsRepo.js';
import { DATAFORSEO } from '../ai/pricing.js';
import { DataForSeoError, dataForSeoConfigured, readPage, searchGoogle } from '../integrations/dataForSeo.js';
import { KEYWORD_ROLES, isOwnPage } from '../../src/config/blogs.js';
import { runWithConcurrencyLimit } from '../utils/concurrency.js';

const SEARCHES = 3; // the primary keyword and 2 others
const MAX_HEADINGS = 40; // of each page
const MAX_QUESTIONS = 15;
const PAGES_AT_ONCE = 5;
// A page with fewer words is a menu or a notice, not its text. And one or two pages say nothing about most.
const LEAST_WORDS = 200;
const LEAST_PAGES = 3;

// Each text once, however it's written: "Is it worth it?" is "is it worth it".
function once(texts) {
  const keys = texts.map(text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim());
  return texts.filter((text, i) => keys[i] && keys.indexOf(keys[i]) === i);
}

export const keywordsToSearch = ({ keywords }) =>
  once(KEYWORD_ROLES.flatMap(role => keywords.filter(k => k.role === role)).map(k => k.keyword.trim())).slice(0, SEARCHES);

// Runs `work` with askFor(items, ask, atOnce), which asks DataForSEO for several things at once. What all of it cost goes in the
// AI log as `part` of the blog, also when something failed.
export async function countingCosts({ blog, part, prompt }, work) {
  let spentUsd = 0;
  // When one fails, the rest is waited for: that's paid for, too.
  const askFor = async (items, ask, atOnce) => {
    let problem = null;
    const answers = await runWithConcurrencyLimit(items, async item => ask(item).then(
      ({ costUsd, ...answer }) => { spentUsd += costUsd; return answer; }, (e) => { problem ??= e; }
    ), atOnce);
    if (problem) throw problem;
    return answers;
  };
  try {
    return await work(askFor);
  } finally {
    if (spentUsd > 0) {
      await insertGenerationLog({
        draftId: blogLogId(blog.id), pageType: 'automated_blog', fieldKey: part, attemptNumber: 1, model: DATAFORSEO,
        prompt, factsJson: '[]', styleVersion: '', output: '', outputTokens: Math.round(spentUsd * 1_000_000)
      });
    }
  }
}

// Returns { lookedAt, searches: [{ keyword, results: [{ position, title, url, site }] }], questions, pages: [{ title, site,
// description, headings, words }] }, as plain data: it's stored with the draft. `pages`: the primary keyword's top 10 without
// our own, and what's on them. Of a page that can't be read, `description` still says what Google shows of it.
export async function lookAtGoogle(blog) {
  // No blog is written without it. One that waits goes on by itself once the login is there.
  if (!dataForSeoConfigured()) throw new DataForSeoError('Google can\'t be searched: DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD aren\'t set. No blog is written without that.', 'key');
  const keywords = keywordsToSearch(blog);
  const search = async (keyword) => ({ keyword, ...await searchGoogle(keyword) });
  // The draft can do without one of these.
  const searchIfPossible = (keyword) => search(keyword).catch((e) => {
    if (e.kind !== 'unavailable') throw e;
    console.warn(`[blogs] blog ${blog.id}: the search for "${keyword}" is left out. ${e.message}`);
    return { costUsd: 0 };
  });
  return countingCosts({ blog, part: 'google_results', prompt: keywords.join('\n') }, async (askFor) => {
    // The primary keyword first: a blog that has to wait for it doesn't pay for the other searches every time.
    const primary = await askFor(keywords.slice(0, 1), search, 1);
    const more = await askFor(keywords.slice(1), searchIfPossible, SEARCHES);
    const found = [...primary, ...more.filter(({ results }) => results)];
    const others = (found[0]?.results || []).filter(({ url, site }) => !isOwnPage(url) && !isOwnPage(`https://${site}`));
    const read = await askFor(others.map(result => result.url), readPage, PAGES_AT_ONCE);
    return {
      lookedAt: new Date().toISOString(),
      searches: found.map(({ keyword, results }) => ({ keyword, results: results.map(({ position, title, url, site }) => ({ position, title, url, site })) })),
      questions: once(found.flatMap(f => f.questions)).slice(0, MAX_QUESTIONS),
      pages: others.map(({ title, site, description }, i) => ({
        title, site, description, headings: read[i].headings.slice(0, MAX_HEADINGS), words: read[i].words >= LEAST_WORDS ? read[i].words : null
      }))
    };
  });
}

// How long most of these pages are: { from, to }, the middle half of them, or null when too few could be read.
export function typicalLength(pages) {
  const lengths = pages.map(page => page.words).filter(Boolean).sort((a, b) => a - b);
  if (lengths.length < LEAST_PAGES) return null;
  const at = (share) => Math.round(lengths[Math.round((lengths.length - 1) * share)] / 100) * 100;
  return { from: at(0.25), to: at(0.75) };
}

// A blog's brief, for the person who reads its draft: what's at the top of Google, what Claude made of it, and the plan of
// the blog. `done`: what the steps of its draft gave. `google` is null when Google wasn't looked at, and `web` when nothing was
// taken from other websites: drafts from before 2027 are like that. Null before there's anything to show.
export function briefOf({ google, web, outline }) {
  if (!google && !outline) return null;
  return {
    google: google ? { lookedAt: google.lookedAt, searches: google.searches, questions: google.questions, length: typicalLength(google.pages) } : null,
    web: web ? { facts: web.facts, read: web.read } : null,
    mostCover: outline?.google?.most_cover || [],
    gap: outline?.google?.gap || '',
    sections: (outline?.sections || []).map(({ heading, points }) => ({ heading, points }))
  };
}
