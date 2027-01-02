// DataForSEO: what Google shows for a search, the text of the pages it finds, and how often people search for what
// (docs.dataforseo.com/v3). Every request
// is paid from a balance that's topped up, so each answer comes with what it cost. The only file that calls DataForSEO.
import { config } from '../config.js';
import { withRetries } from '../utils/retry.js';

// Google in India, in English, on a computer: what the team sees when it searches.
const INDIA = { location_code: 2356, language_code: 'en' };
const PLACE = { ...INDIA, device: 'desktop' };
const TOP = 10;

// `kind`: key (it didn't accept the login, or the balance is used up), unavailable (busy or can't be reached - worth
// trying again later), refused. `askAgain`: whether a second try right away makes sense. `paid`: whether it may have cost something.
export class DataForSeoError extends Error {
  constructor(message, kind, { askAgain = kind === 'unavailable', paid = false } = {}) {
    super(message);
    this.name = 'DataForSeoError';
    this.kind = kind;
    this.askAgain = askAgain;
    this.paid = paid;
  }
}

export const dataForSeoConfigured = () => !!(config.dataForSeo.login && config.dataForSeo.password);

const RETRY_DELAYS_MS = [2000, 10000, 30000];
let retryDelaysMs = RETRY_DELAYS_MS;
export function __setDataForSeoRetryDelaysForTests(delays) {
  retryDelaysMs = delays || RETRY_DELAYS_MS;
}

// Its own status codes (docs.dataforseo.com/v3/appendix/errors). The HTTP status only says something when there's no
// answer to read.
const OK = 20000;
const NO_RESULTS = 40102;
// Google gave it an error. It has tried several times itself by then, and doesn't charge for it.
const GOOGLE_FAILED = 40101;
function problemOf(code, said) {
  const message = String(said || 'no reason given').slice(0, 300);
  if (code === 40104) return new DataForSeoError('The DataForSEO account has to be verified first, on its website.', 'key');
  if ([40100, 401, 403].includes(code)) return new DataForSeoError('DataForSEO didn\'t accept the login in DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD.', 'key');
  if ([40200, 40210, 402].includes(code)) return new DataForSeoError('The DataForSEO account has run out of credit.', 'key');
  if (code === GOOGLE_FAILED) return new DataForSeoError('Google gave DataForSEO an error in place of its results.', 'unavailable', { askAgain: false });
  if ([40103, 40202, 40209, 429].includes(code) || (code >= 500 && code < 600) || code >= 50000) return new DataForSeoError(`DataForSEO is busy (${code}): ${message}`, 'unavailable');
  return new DataForSeoError(`DataForSEO refused the request (${code}): ${message}`, 'refused');
}

// One task per request: a "live" one takes no more. Returns { result, costUsd }; `result` is null when nothing was found.
async function request(path, task) {
  let res, body;
  try {
    res = await fetch(`${config.dataForSeo.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`${config.dataForSeo.login}:${config.dataForSeo.password}`).toString('base64')}`
      },
      body: JSON.stringify([task]),
      signal: AbortSignal.timeout(config.limits.dataForSeoTimeoutMs)
    });
    body = await res.json().catch(() => null);
  } catch (e) {
    // It has had minutes for its answer, and what it does after that may be charged.
    if (e.name === 'TimeoutError') throw new DataForSeoError('DataForSEO didn\'t answer in time.', 'unavailable', { askAgain: false, paid: true });
    throw new DataForSeoError(`DataForSEO couldn't be reached (${e.message}).`, 'unavailable');
  }
  if (!body?.status_code) throw problemOf(res.ok ? 500 : res.status, 'an answer that can\'t be read');
  const answered = body.status_code === OK ? body.tasks?.[0] : body;
  if (![OK, NO_RESULTS].includes(answered?.status_code)) throw problemOf(answered?.status_code ?? 500, answered?.status_message);
  return { result: answered.result?.[0] || null, costUsd: Number(body.cost) || 0 };
}
const patiently = (attempt) => withRetries(attempt, { delaysMs: retryDelaysMs, canRetry: e => e.askAgain });

const oneLine = (text, most) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, most).trim();
const isWebAddress = (url) => /^https?:\/\//i.test(url || '');
// Google gives programs a link of its own (google.com/goto?...) in place of a result's address. DataForSEO looks up where it
// leads when it's asked to; one it couldn't look up stays as it is.
export const isGoogleLink = (url) => /^https?:\/\/(?:www\.)?google\.[a-z.]+\/(?:goto|url)\b/i.test(url || '');
// The website a result is on. Under a link of Google's, that's what Google shows above the title: "https://www.site.com › mba".
const siteOf = ({ url, domain, breadcrumb }) =>
  oneLine((isGoogleLink(url) && /^(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i.exec(breadcrumb || '')?.[1]) || domain, 200).replace(/^www\./, '');

// Google's top 10 for a search, without ads: { results: [{ position, title, url, site, description }], questions, costUsd }.
// `questions`: what Google says "people also ask". `onlyOn`: only websites whose name ends with one of these ("ac.in"). Such a
// search costs five times as much, and is without the questions.
export async function searchGoogle(keyword, { onlyOn = [] } = {}) {
  const { result, costUsd } = await patiently(() => request('/serp/google/organic/live/advanced', {
    ...(onlyOn.length ? { keyword: `${keyword} (${onlyOn.map(end => `site:${end}`).join(' OR ')})` } : { keyword, people_also_ask_click_depth: 1 }),
    ...PLACE, depth: TOP, resolve_goto_urls: true
  }));
  const items = result?.items || [];
  return {
    results: items.filter(item => item.type === 'organic' && isWebAddress(item.url)).slice(0, TOP).map((item, i) => ({
      position: item.rank_group || i + 1, title: oneLine(item.title, 300) || item.url, url: item.url,
      site: siteOf(item), description: oneLine(item.description, 500)
    })),
    questions: items.filter(item => item.type === 'people_also_ask').flatMap(item => item.items || []).map(q => oneLine(q.title, 300)).filter(Boolean),
    costUsd
  };
}

const wordsIn = (text) => (String(text || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu) || []).length;

// A part of a page as text: its heading, its paragraphs, and each row of its tables on a line.
const textOfTopic = ({ h_title: title, primary_content: parts, table_content: tables }) => [
  title && `## ${title}`, ...(parts || []).map(part => part.text),
  ...(tables || []).flatMap(({ header, body, footer }) => [header, body, footer].flatMap(rows => rows || []))
    .map(row => (row.row_cells || []).map(cell => oneLine(cell.text, 1000)).join(' | '))
].filter(Boolean).join('\n');

// What's on a web page: { headings, words, text, costUsd }. `words` is null and `text` '' when it couldn't be read: some websites
// let no program in, and that's no reason to stop. It's tried once.
export async function readPage(url) {
  const nothing = { headings: [], words: null, text: '', costUsd: 0 };
  if (isGoogleLink(url)) return nothing;
  let answer;
  try {
    answer = await request('/on_page/content_parsing/live', { url });
  } catch (e) {
    if (e.kind === 'key') throw e;
    return nothing;
  }
  const page = answer.result?.items?.[0];
  const topics = page?.status_code >= 400 ? [] : [page?.page_content?.main_topic, page?.page_content?.secondary_topic].flatMap(topic => topic || []);
  const words = topics.reduce((sum, topic) => sum + wordsIn(topic.h_title) + (topic.primary_content || []).reduce((n, part) => n + wordsIn(part.text), 0), 0);
  return {
    headings: [...new Set(topics.map(topic => oneLine(topic.h_title, 200)).filter(Boolean))], words: words || null,
    text: topics.map(textOfTopic).filter(Boolean).join('\n'), costUsd: answer.costUsd
  };
}

// ---------------------------------------------------------------- how often people search for what (DataForSEO Labs)

// { keyword, volume, difficulty, intent, core }: how many search for it a month, how hard it is to be at the top, 0 to 100, what
// they want, and the keyword that it's another wording of. Each is null when DataForSEO doesn't know.
function numbersOf(data) {
  const keyword = oneLine(data?.keyword, 150).toLowerCase();
  const number = (value) => (Number.isFinite(value) ? Math.round(value) : null);
  return keyword && {
    keyword, volume: number(data.keyword_info?.search_volume), difficulty: number(data.keyword_properties?.keyword_difficulty),
    intent: data.search_intent_info?.main_intent || null, core: oneLine(data.keyword_properties?.core_keyword, 150).toLowerCase() || null
  };
}
const labs = (path, task) => patiently(() => request(`/dataforseo_labs/google/${path}/live`, { ...INDIA, ...task }));

// The keywords that Google shows a website for, the most searched ones first: { rows, costUsd }, each of numbersOf and with
// its { position, url }. `onlyBlog`: only its articles, whose address has "/blog" in it. `about`: only keywords with one of these words
// in them. `skip`: how many were asked for before.
export async function keywordsOfSite(site, { limit, skip = 0, onlyBlog = false, about = [] }) {
  const joined = (conditions, word) => (conditions.length > 1 ? conditions.flatMap((condition, i) => (i ? [word, condition] : [condition])) : conditions[0]);
  const conditions = [['keyword_data.search_intent_info.main_intent', '=', 'informational']];
  if (onlyBlog) conditions.push(['ranked_serp_element.serp_item.relative_url', 'like', '%/blog%']);
  if (about.length) conditions.push(joined(about.map(word => ['keyword_data.keyword', 'like', `%${word}%`]), 'or'));
  const { result, costUsd } = await labs('ranked_keywords', {
    target: site, item_types: ['organic'], limit, offset: skip, filters: joined(conditions, 'and'),
    order_by: ['keyword_data.keyword_info.search_volume,desc']
  });
  const rows = (result?.items || []).flatMap(({ keyword_data: data, ranked_serp_element: ranked }) => {
    const numbers = numbersOf(data);
    return numbers ? [{ ...numbers, position: ranked?.serp_item?.rank_group ?? null, url: oneLine(ranked?.serp_item?.url, 1000) }] : [];
  });
  return { rows, costUsd };
}

// What else people search for who search for these: { rows, costUsd }, the closest first.
export async function keywordsAround(keywords, { limit }) {
  const { result, costUsd } = await labs('keyword_ideas', { keywords: keywords.map(k => k.toLowerCase()), limit });
  return { rows: (result?.items || []).map(numbersOf).filter(Boolean), costUsd };
}

// The same for one keyword, with the ones that have all its words: { own, rows, costUsd }. `own`: what's known about the keyword
// itself, or null.
export async function keywordsWith(keyword, { limit }) {
  const { result, costUsd } = await labs('keyword_suggestions', { keyword: keyword.toLowerCase(), include_seed_keyword: true, limit });
  const seed = result?.seed_keyword_data;
  return { own: (seed && numbersOf({ keyword, ...seed })) || null, rows: (result?.items || []).map(numbersOf).filter(Boolean), costUsd };
}
