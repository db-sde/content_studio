// Copyscape: which websites have a text, word for word (copyscape.com/api-guide.php). Every search is paid from a balance
// that's topped up, and its answer says what it cost. The only file that calls Copyscape.
import { config } from '../config.js';
import { withRetries } from '../utils/retry.js';

const COMPARED = 10; // websites whose whole page is compared with the text: the most there is, for the same price
const OUR_SITE = 'degreebaba.com';
const MOST_USD = 1; // for one search: a blog of nearly 10,000 words. It only stops a wrong paste

// `kind`: key (it didn't accept the login, or the balance is used up), unavailable (busy or can't be reached - worth trying
// again later), no_answer (it got the text and may have charged for it, but the answer never came: not to be tried
// without end), refused.
export class CopyscapeError extends Error {
  constructor(message, kind) {
    super(message);
    this.name = 'CopyscapeError';
    this.kind = kind;
  }
}

export const copyscapeConfigured = () => !!(config.copyscape.username && config.copyscape.apiKey);

const RETRY_DELAYS_MS = [2000, 10000];
let retryDelaysMs = RETRY_DELAYS_MS;
export function __setCopyscapeRetryDelaysForTests(delays) {
  retryDelaysMs = delays || RETRY_DELAYS_MS;
}

const LOGIN = 'Copyscape didn\'t accept the login in COPYSCAPE_USERNAME and COPYSCAPE_API_KEY.';

// It says what's wrong in words only, with no code for it.
function problemOf(said) {
  const message = String(said).replace(/\s+/g, ' ').trim().slice(0, 300);
  if (/credit|balance/i.test(message)) return new CopyscapeError('The Copyscape account has run out of credit.', 'key');
  if (/user ?name|api key|log ?in|password|authenti|authori[sz]/i.test(message)) return new CopyscapeError(LOGIN, 'key');
  return new CopyscapeError(`Copyscape refused the request: ${message}`, 'refused');
}

// There was no connection, so it never got the text.
const NEVER_SENT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'];

async function request(params) {
  let res;
  try {
    res = await fetch(config.copyscape.baseUrl, {
      method: 'POST',
      body: new URLSearchParams({ u: config.copyscape.username, k: config.copyscape.apiKey, e: 'UTF-8', f: 'json', ...params }),
      signal: AbortSignal.timeout(config.limits.copyscapeTimeoutMs)
    });
  } catch (e) {
    if (NEVER_SENT.includes(e.cause?.code)) throw new CopyscapeError(`Copyscape couldn't be reached (${e.cause.code}).`, 'unavailable');
    throw new CopyscapeError(e.name === 'TimeoutError' ? 'Copyscape didn\'t answer in time.' : `The connection to Copyscape broke off (${e.message}).`, 'no_answer');
  }
  if (res.status === 429 || res.status >= 500) throw new CopyscapeError(`Copyscape is busy (${res.status}).`, 'unavailable');
  if ([401, 403].includes(res.status)) throw new CopyscapeError(LOGIN, 'key');
  const body = await res.json().catch(() => null);
  if (body?.error) throw problemOf(body.error);
  if (!res.ok) throw new CopyscapeError(`Copyscape refused the request (${res.status}).`, 'refused');
  if (!Number.isFinite(Number(body?.querywords ?? NaN))) throw new CopyscapeError('Copyscape\'s answer couldn\'t be read.', 'no_answer');
  return body;
}

const number = (value) => Number(value) || 0;
const oneLine = (text, most) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, most).trim();
// The passages of a text come as one, with "..." between them.
const pieces = (text) => String(text ?? '').split(/\.{3,}|…/).map(piece => piece.trim()).filter(Boolean);

// The websites, other than ours, that have some of `text`: { words, percent, passages, matches, costUsd }. `percent`: how
// much of the text is on any of them. `matches`: [{ title, url, percent, passages }], the one that has the most first.
// `passages`: what's the same, as Copyscape gives it back; only an extract for a website whose page it couldn't read.
export async function searchCopyscape(text) {
  const answer = await withRetries(
    () => request({ o: 'csearch', t: text, c: COMPARED, i: OUR_SITE, l: MOST_USD.toFixed(2) }),
    { delaysMs: retryDelaysMs, canRetry: e => e.kind === 'unavailable' }
  );
  const words = number(answer.querywords);
  // Without the whole page, it only says how many words are the same at least. Some websites (Facebook, Scribd) give it a
  // login page instead, and it then says that nothing on that is the same.
  const sameOn = ({ percentmatched, textmatched, minwordsmatched, textsnippet }) => (number(percentmatched)
    ? { percent: number(percentmatched), passages: pieces(textmatched) }
    : { percent: words && Math.round((number(minwordsmatched) / words) * 100), passages: pieces(textsnippet) });
  const matches = (Array.isArray(answer.result) ? answer.result : []).filter(({ url }) => /^https?:\/\//i.test(url || '') && URL.canParse(url)).map(match => ({
    title: oneLine(match.title, 200) || match.url, url: match.url, ...sameOn(match)
  })).sort((a, b) => b.percent - a.percent).slice(0, COMPARED);
  // Its own total only counts the pages it could read.
  const all = { percent: number(answer.allpercentmatched), passages: pieces(answer.alltextmatched) };
  const { percent, passages } = matches[0]?.percent > all.percent ? matches[0] : all;
  return { words, percent, passages, matches, costUsd: number(answer.cost) };
}
