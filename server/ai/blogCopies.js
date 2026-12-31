// Whether the text of an automated blog is on other websites, too. Copyscape looks for that on the internet, and every
// search is paid for. So a rule that the Admin sets says which drafts Content Studio checks by itself; a person can have any
// blog checked. It gets the blog's text, without the FAQ.
import { config } from '../config.js';
import { copyscapeConfigured, searchCopyscape } from '../integrations/copyscape.js';
import { getBlogSettings, getCopyscapeHistory } from '../repositories/blogSettingsRepo.js';
import { blogLogId } from '../repositories/blogsRepo.js';
import { insertGenerationLog } from '../repositories/generationLogsRepo.js';
import { ONE_IN, copyscapeNow } from '../../src/config/blogs.js';
import { eachWord } from '../../src/utils/wholeWords.js';
import { checkInBackground } from './blogChecks.js';
import { linesOf } from './blogFactCheck.js';
import { COPYSCAPE } from './pricing.js';

// How things stand with Copyscape: { ready, rule, limit, often, firstAt, lastAt, checked, over, passedOver, inrPerUsd }.
// `ready`: this server has a login for it. `often`: what the rule comes down to today (copyscapeNow). The rest is about the
// drafts that Content Studio has checked by itself (getCopyscapeHistory).
export async function copyscapeStatus() {
  const { rule, limit } = await getBlogSettings();
  const history = await getCopyscapeHistory(limit);
  return { ready: copyscapeConfigured(), rule, limit, ...history, often: copyscapeNow({ rule, ...history }), inrPerUsd: config.usdToInrRate };
}

// Whether the rule wants the next draft checked: { check }.
export async function pickForCopyscape() {
  const { often, lastAt, passedOver } = await copyscapeStatus();
  return { check: often === 'every' || !lastAt || passedOver >= ONE_IN - 1 };
}

// Copyscape's passages as they are in our text: [{ text, words }]. Without the few it gives back differently, and those so
// short that they could be anywhere.
const LEAST_WORDS = 4;
function passagesOf(text) {
  const words = eachWord(text);
  const all = ` ${words.map(w => w.word).join(' ')} `;
  return (pieces) => pieces.flatMap((piece) => {
    const sought = eachWord(piece);
    const at = sought.length < LEAST_WORDS ? -1 : all.indexOf(` ${sought.map(w => w.word).join(' ')} `);
    if (at === -1) return [];
    const first = all.slice(0, at).split(' ').length - 1;
    return [{ text: text.slice(words[first].from, words[first + sought.length - 1].to), words: sought.length }];
  });
}

// Returns { words, percent, passages, matches }, as it's stored and shown (src/blogs/CopiesSection.jsx). `percent`: how much
// of the text is on other websites. `passages`: [{ text, words }], that part of it. `matches`: the websites that have the
// most of it, [{ title, url, percent, passages }].
export async function findCopies({ blog }) {
  const text = linesOf({ body: blog.body, faq: [] }).map(line => line.text).join('\n');
  const { words, percent, passages, matches, costUsd } = await searchCopyscape(text);
  await insertGenerationLog({
    draftId: blogLogId(blog.id), pageType: 'automated_blog', fieldKey: 'copied_text', attemptNumber: 1, model: COPYSCAPE,
    prompt: `${words} words`, factsJson: '[]', styleVersion: '', output: `${percent}%`, outputTokens: Math.round(costUsd * 1_000_000)
  });
  const inOurs = passagesOf(text);
  return { words, percent, passages: inOurs(passages), matches: matches.map(match => ({ ...match, passages: inOurs(match.passages) })) };
}

export const startCopyCheck = (blog) => checkInBackground(blog, 'copies', findCopies);
