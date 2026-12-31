// DataForSEO: what Google shows for a search, and the text of the pages it finds (docs.dataforseo.com/v3). Every request
// is paid from a balance that's topped up, so each answer comes with what it cost. The only file that calls DataForSEO.
import { config } from '../config.js';
import { withRetries } from '../utils/retry.js';

// Google in India, in English, on a computer: what the team sees when it searches.
const PLACE = { location_code: 2356, language_code: 'en', device: 'desktop' };
const TOP = 10;

// `kind`: key (it didn't accept the login, or the balance is used up), unavailable (busy or can't be reached - worth
// trying again later), refused. `askAgain`: whether a second try right away makes sense.
export class DataForSeoError extends Error {
  constructor(message, kind, { askAgain = kind === 'unavailable' } = {}) {
    super(message);
    this.name = 'DataForSeoError';
    this.kind = kind;
    this.askAgain = askAgain;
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
    if (e.name === 'TimeoutError') throw new DataForSeoError('DataForSEO didn\'t answer in time.', 'unavailable', { askAgain: false });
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
const isGoogleLink = (url) => /^https?:\/\/(?:www\.)?google\.[a-z.]+\/(?:goto|url)\b/i.test(url || '');
// The website a result is on. Under a link of Google's, that's what Google shows above the title: "https://www.site.com › mba".
const siteOf = ({ url, domain, breadcrumb }) =>
  oneLine((isGoogleLink(url) && /^(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i.exec(breadcrumb || '')?.[1]) || domain, 200).replace(/^www\./, '');

// Google's top 10 for a search, without ads: { results: [{ position, title, url, site, description }], questions, costUsd }.
// `questions`: what Google says "people also ask".
export async function searchGoogle(keyword) {
  const { result, costUsd } = await patiently(() => request('/serp/google/organic/live/advanced', {
    keyword, ...PLACE, depth: TOP, people_also_ask_click_depth: 1, resolve_goto_urls: true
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

// What's on a web page: { headings, words, costUsd }. `words` is null when its text couldn't be read: some websites let no
// program in, and that's no reason to stop. It's tried once.
export async function readPage(url) {
  if (isGoogleLink(url)) return { headings: [], words: null, costUsd: 0 };
  let answer;
  try {
    answer = await request('/on_page/content_parsing/live', { url });
  } catch (e) {
    if (e.kind === 'key') throw e;
    return { headings: [], words: null, costUsd: 0 };
  }
  const page = answer.result?.items?.[0];
  const topics = page?.status_code >= 400 ? [] : [page?.page_content?.main_topic, page?.page_content?.secondary_topic].flatMap(topic => topic || []);
  const words = topics.reduce((sum, topic) => sum + wordsIn(topic.h_title) + (topic.primary_content || []).reduce((n, part) => n + wordsIn(part.text), 0), 0);
  return { headings: [...new Set(topics.map(topic => oneLine(topic.h_title, 200)).filter(Boolean))], words: words || null, costUsd: answer.costUsd };
}
