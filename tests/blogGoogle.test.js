// The brief of a blog (server/blogDrafting/google.js): Google's top 10 for its keywords, what those pages cover and what
// people ask, looked up before Claude makes the outline. DataForSEO, Claude and Gemini are stand-ins. What is taken over from
// those pages is in blogWeb.test.js.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { startDataForSeo } from './helpers/dataForSeoStub.js';
import { startGemini } from './helpers/geminiStub.js';
import { addKbPage, nmimsMba } from './helpers/kbPages.js';
import { config } from '../server/config.js';
import { briefOf, keywordsToSearch, typicalLength } from '../server/blogDrafting/google.js';
import { draftBlogs } from '../server/blogDrafting/run.js';
import { __setDataForSeoRetryDelaysForTests as setRetryDelays } from '../server/integrations/dataForSeo.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';

const TOP = ['https://www.one.example.test/mba', 'https://degreebaba.com/nmims-online-mba/', 'https://two.example.test/', 'https://three.example.test/', 'https://closed.example.test/'];
const OUTLINE = { title: 'What the NMIMS Online MBA Costs', introduction: ['What the fee is'], sections: [{ heading: 'The fees', points: ['The total fee', 'EMI'], words: 200 }] };
const FOUND = { most_cover: ['Fees', 'Eligibility'], gap: 'Paying from abroad' };
const REST = { faq: [], seo_titles: ['NMIMS Fees'], meta_descriptions: ['Fees.'], slug: 'nmims fees', summary: 'What it costs.' };

const claude = {};
const tagIn = (text, name) => new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(text)?.[1];
function answerTo(body) {
  const { content } = body.messages[0];
  const prompt = typeof content === 'string' ? content : content.map(c => c.text).join('\n');
  const asked = body.output_config.format?.schema.properties;
  const kind = !asked ? 'part' : asked.facts ? 'web' : asked.sections ? 'outline' : asked.claims ? 'check' : 'rest';
  claude.requests.push({ kind, prompt, system: JSON.stringify(body.system), asked });
  if (claude[kind] instanceof Error) throw claude[kind];
  const answer = {
    part: () => claude.part, web: () => ({ facts: [] }), check: () => ({ claims: [] }), rest: () => REST,
    outline: () => ({ ...OUTLINE, ...(asked.google ? { google: FOUND } : {}) })
  }[kind]();
  return { content: [{ type: 'text', text: typeof answer === 'string' ? answer : JSON.stringify(answer) }], stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 } };
}

let t, gemini, seo, senior;
before(async () => {
  t = await startTestApp();
  gemini = await startGemini();
  seo = await startDataForSeo();
  config.gemini.apiKey = 'test-gemini-key';
  setRetryDelays([1, 1, 1]);
  senior = await t.createUser('Senior Google', 'senior');
  setAnthropicClient({ messages: { stream: (body) => ({ finalMessage: async () => answerTo(body) }) } });
  await addKbPage(t, await nmimsMba(t), { title: 'NMIMS Online MBA', text: 'The fees of the NMIMS Online MBA.', facts: [['fee', 'INR 1,79,000', 'total', '179000']] });
});
after(async () => { setAnthropicClient(null); setRetryDelays(null); await seo.close(); await gemini.close(); await t.close(); });
beforeEach(async () => {
  await t.query('DELETE FROM blogs');
  await t.query('DELETE FROM generation_logs');
  Object.assign(claude, { requests: [], outline: null, part: '<p>The total is INR 1,79,000.</p>' });
  Object.assign(seo, {
    searches: [], pages: [], failures: [], broken: [],
    google: (keyword) => (keyword === 'nmims online mba fees' ? { results: TOP, ask: ['Is it worth it?', 'What does it cost?'] } : { results: [TOP[0]], ask: ['is it worth it', 'Who can apply?'] }),
    page: (url) => (url.includes('closed') ? null : { headings: ['The MBA', 'Fees', 'Fees', 'Eligibility in 2021: 77%'], words: { one: 1580, two: 2210, three: 1900 }[/(one|two|three)/.exec(url)[1]] })
  });
  Object.assign(config.dataForSeo, { login: 'team@example.test', password: 'test-dataforseo-password' });
});

const get = async (id) => (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
async function approvedTopic() {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic: 'What does the NMIMS Online MBA cost?' })).body.blog;
  const keywords = [['nmims emi', 'tertiary'], ['nmims mba cost', 'secondary'], ['nmims online mba fees', 'primary'], ['nmims scholarship', 'tertiary']].map(([keyword, role]) => ({ keyword, role }));
  assert.equal((await t.api(senior, 'PUT', `/api/blogs/${id}`, { version: 1, changes: { angle: 'For someone who works', keywords } })).status, 200);
  assert.equal((await t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action: 'approve_topic', version: 2 })).status, 200);
  return id;
}
// The searches for official websites only are for blogWeb.test.js.
const searches = () => seo.searches.filter(s => !s.keyword.includes('site:'));
const kinds = () => claude.requests.map(r => r.kind);

test('Google India is asked for the primary keyword and 2 others, and the top pages are read', async () => {
  const id = await approvedTopic();
  assert.equal((await draftBlogs()).finished, 1);
  assert.deepEqual(searches().map(s => s.keyword).sort(), ['nmims emi', 'nmims mba cost', 'nmims online mba fees']);
  for (const search of searches()) assert.deepEqual([search.location_code, search.language_code, search.depth], [2356, 'en', 10]);
  assert.deepEqual([...new Set(seo.pages.map(p => p.url))].sort(), TOP.filter(url => !url.includes('degreebaba')).sort(), 'the first keyword\'s, but not our own page');

  const { brief, stage, costInr } = await get(id);
  assert.equal(stage, 'senior_review');
  const [first, ...others] = brief.google.searches;
  assert.deepEqual([first.keyword, ...others.map(s => s.keyword)], ['nmims online mba fees', 'nmims mba cost', 'nmims emi']);
  assert.deepEqual(first.results.map(r => [r.position, r.url]), TOP.map((url, i) => [i + 1, url]), 'in Google\'s order, without the ad');
  assert.equal(first.results[0].site, 'one.example.test');
  assert.deepEqual(brief.google.questions, ['Is it worth it?', 'What does it cost?', 'Who can apply?'], 'each once');
  assert.deepEqual(brief.google.length, { from: 1900, to: 2200 });
  assert.deepEqual([brief.mostCover, brief.gap], [FOUND.most_cover, FOUND.gap]);
  assert.deepEqual(brief.sections, [{ heading: 'The fees', points: ['The total fee', 'EMI'] }]);
  assert.ok(Math.abs(costInr / config.usdToInrRate - (3 * 0.004 + 5 * 0.004 + seo.pages.length * 0.00015)) < 1e-6, 'what DataForSEO charged is in the blog\'s cost');
});

test('Claude plans with what Google shows, but takes no figure from it', async () => {
  const id = await approvedTopic();
  claude.part = '<p>The total is INR 1,79,000, and 77% get in.</p>';
  await draftBlogs();
  const outline = claude.requests.find(r => r.kind === 'outline');
  const google = JSON.parse(tagIn(outline.prompt, 'google'));
  assert.deepEqual(google.top_pages[0], { title: 'Page 1 on nmims online mba fees', site: 'one.example.test', description: 'What it says.', words: 1588, headings: ['The MBA', 'Fees', 'Eligibility in 2021: 77%'] });
  assert.deepEqual(google.top_pages.at(-1), { title: 'Page 5 on nmims online mba fees', site: 'closed.example.test', description: 'What it says.', headings: [] }, 'one that lets no program in');
  assert.deepEqual(google.other_searches.map(s => s.keyword), ['nmims mba cost', 'nmims emi']);
  assert.match(outline.system, /Never take a figure, a claim or a heading over from <google>/);
  const parts = claude.requests.filter(r => r.kind === 'part');
  assert.ok(parts.every(r => !r.prompt.includes('<google>')));
  assert.match(parts.find(r => r.prompt.includes('<your_text>')).prompt, /aren't in <facts>: 77\. Write it again/);
  assert.match(tagIn(claude.requests.find(r => r.kind === 'rest').prompt, 'people_ask'), /Who can apply/);
  assert.equal((await get(id)).stage, 'senior_review');
});

test('the brief is there while the draft is still being written', async () => {
  const id = await approvedTopic();
  claude.part = '';
  await draftBlogs();
  const { drafting, brief } = (await t.api(senior, 'GET', `/api/blogs/${id}/drafting`)).body;
  assert.match(drafting.problem, /empty/);
  assert.equal(brief.google.searches.length, 3);
  claude.part = '<p>Here it is.</p>';
  await draftBlogs();
  assert.equal((await get(id)).stage, 'senior_review');
  assert.equal(searches().length, 3, 'and Google isn\'t paid for twice');
});

test('without a DataForSEO login no draft is written, and it goes on once there is one', async () => {
  config.dataForSeo.password = '';
  const id = await approvedTopic();
  for (let run = 1; run <= 4; run++) await draftBlogs();
  const { stage, drafting, brief } = await get(id);
  assert.match(drafting.problem, /^Google can't be searched: DATAFORSEO_LOGIN/);
  assert.deepEqual([stage, drafting.stopped, brief, claude.requests.length], ['drafting', false, null, 0]);
  config.dataForSeo.password = 'test-dataforseo-password';
  await draftBlogs();
  assert.equal((await get(id)).stage, 'senior_review');
});

test('when the account has no credit or the login is wrong, the blog waits and says why, and Claude isn\'t paid', async () => {
  const id = await approvedTopic();
  for (const [failure, problem] of [
    [[402, 40200], /run out of credit/], [[200, 40210], /run out of credit/], [[200, 40104], /has to be verified/], [[200, 40501], /refused the request \(40501\)/]
  ]) {
    seo.failures = [failure];
    await draftBlogs();
    const { drafting } = await get(id);
    assert.match(drafting.problem, problem);
    assert.equal(drafting.stopped, false);
  }
  config.dataForSeo.password = 'wrong';
  await draftBlogs();
  assert.match((await get(id)).drafting.problem, /didn't accept the login/);
  assert.deepEqual(kinds(), []);
  config.dataForSeo.password = 'test-dataforseo-password';
  await draftBlogs();
  assert.equal((await get(id)).stage, 'senior_review', 'it goes on by itself');
});

test('a busy DataForSEO is asked again, and a page that can\'t be read stops nothing', async () => {
  seo.failures = [[200, 40209], [500, 50000], [200, 50401]];
  const id = await approvedTopic();
  await draftBlogs();
  assert.equal(searches().length, 6);
  assert.equal((await get(id)).stage, 'senior_review');

  seo.page = () => null;
  const second = await approvedTopic();
  await draftBlogs();
  const { stage, brief } = await get(second);
  assert.deepEqual([stage, brief.google.length], ['senior_review', null]);
});

test('when Google gives an error, another keyword is left out, and the primary one is waited for', async () => {
  const id = await approvedTopic();
  seo.broken = ['nmims online mba fees'];
  for (let run = 1; run <= 4; run++) await draftBlogs();
  const { drafting } = await get(id);
  assert.match(drafting.problem, /Google gave DataForSEO an error/);
  assert.equal(drafting.stopped, false);
  assert.deepEqual([searches().length, claude.requests.length], [4, 0], 'asked once in each run, and nothing else is paid for');

  seo.broken = ['nmims mba cost'];
  await draftBlogs();
  const { stage, brief } = await get(id);
  assert.equal(stage, 'senior_review');
  assert.deepEqual(brief.google.searches.map(s => s.keyword), ['nmims online mba fees', 'nmims emi']);
  assert.equal(searches().length, 7);
});

test('a result whose address Google hides is in the list with its website, but isn\'t read', async () => {
  seo.google = () => ({ results: TOP, hidden: TOP.slice(0, 2) });
  const id = await approvedTopic();
  await draftBlogs();
  const { stage, brief } = await get(id);
  assert.equal(stage, 'senior_review');
  assert.deepEqual(brief.google.searches[0].results.map(r => r.site), ['one.example.test', 'degreebaba.com', 'two.example.test', 'three.example.test', 'closed.example.test']);
  assert.deepEqual([...new Set(seo.pages.map(p => p.url))].sort(), TOP.slice(2).sort(), 'Google\'s own link isn\'t paid for');
  const google = JSON.parse(tagIn(claude.requests.find(r => r.kind === 'outline').prompt, 'google'));
  assert.deepEqual(google.top_pages.map(p => p.site), ['one.example.test', 'two.example.test', 'three.example.test', 'closed.example.test'], 'our own page isn\'t another website\'s');
});

test('a search without results is no problem', async () => {
  seo.google = () => null;
  const id = await approvedTopic();
  await draftBlogs();
  const { stage, brief } = await get(id);
  assert.equal(stage, 'senior_review');
  assert.deepEqual([brief.google.searches.map(s => s.results), brief.google.questions], [[[], [], []], []]);
});

test('which keywords are looked up, how long pages are, and a brief of nothing', () => {
  const k = (keyword, role) => ({ keyword, role });
  assert.deepEqual(keywordsToSearch({ keywords: [k('d', 'tertiary'), k('B ', 'secondary'), k('b', 'secondary'), k('', 'secondary'), k('a', 'primary')] }), ['a', 'B', 'd']);
  const lengths = (...words) => typicalLength(words.map(n => ({ words: n })));
  assert.equal(lengths(1200, 1500, null), null, 'two pages say nothing about most');
  assert.deepEqual(lengths(400, 1580, 1720, 1900, 2210, 9000), { from: 1600, to: 2200 }, 'not the shortest and the longest');
  assert.equal(briefOf({}), null);
});
