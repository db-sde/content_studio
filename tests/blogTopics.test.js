// Finding topics for the automated blogs (server/blogTopics/): the monthly search, the checks of one topic, the list, the settings
// and what the screens say about them. DataForSEO, Claude and Gemini are stand-ins.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { startDataForSeo } from './helpers/dataForSeoStub.js';
import { startGemini } from './helpers/geminiStub.js';
import { addKbPage } from './helpers/kbPages.js';
import { config } from '../server/config.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';
import { asTopic } from '../server/blogTopics/choose.js';
import { clustersOf, supporting, withWords } from '../server/blogTopics/clusters.js';
import { countsAsTry, researchTopic } from '../server/blogTopics/research.js';
import { findTopics, isMonthlyDue } from '../server/blogTopics/run.js';
import { compareWithPages, fitOf, relevanceOf, scoreOf } from '../server/blogTopics/score.js';
import { siteSorter } from '../server/blogTopics/sites.js';
import { __forgetPagesForTests as forgetPages } from '../server/blogTopics/steps.js';
import { comparison, keywordKey } from '../server/blogTopics/words.js';
import { __setDataForSeoRetryDelaysForTests as setRetryDelays } from '../server/integrations/dataForSeo.js';
import { __setGeminiRetryDelaysForTests as setGeminiRetryDelays } from '../server/integrations/geminiEmbeddings.js';
import { universitiesIn } from '../server/kb/tagging.js';
import { askForSearch, claimTopic, getTopic } from '../server/repositories/blogTopicsRepo.js';
import { asSearch, searchPriceUsd, siteName, verdictOf } from '../src/config/topics.js';
import { angleText, decisionOf, isShown, rankingLine, searchLine, stepLines, waitingLine } from '../src/blogs/topicRules.js';

const ANGLES = {
  most_cover: ['Validity', 'Fees'], gap: 'Permission from the department', topic: 'Online MBA for government employees', reason: 'Steady searches and low difficulty.',
  angles: ['A guide', 'Five doubts', 'A comparison'].map(title => ({ title, description: `${title} for staff.`, why: 'Fills the gap above' }))
};
const claude = { requests: [] };
function answerTo(body) {
  const { content } = body.messages[0];
  claude.requests.push({ prompt: typeof content === 'string' ? content : content.map(c => c.text).join('\n'), system: JSON.stringify(body.system) });
  if (claude.problem) throw claude.problem;
  return { content: [{ type: 'text', text: JSON.stringify(ANGLES) }], stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 500 } };
}

const GOVERNMENT = ['online mba for government employees', 1900, 24];
const TOP = ['https://rivalone.example/blog/mba-gov/', 'https://www.shiksha.com/mba', 'https://www.ugc.ac.in/x', 'https://www.onlinenmims.com/mba', 'https://degreebaba.com/online-mba/', 'https://blog.rivalthree.example/a', 'https://www.youtube.com/watch'];

let t, gemini, seo, admin, senior, intern, universities;
before(async () => {
  t = await startTestApp();
  gemini = await startGemini();
  seo = await startDataForSeo();
  Object.assign(config.gemini, { apiKey: 'test-gemini-key' });
  setRetryDelays([1, 1, 1]);
  setGeminiRetryDelays([1, 1]);
  [admin, senior, intern] = [await t.createUser('Admin Topics', 'admin'), await t.createUser('Senior Topics', 'senior'), await t.createUser('Intern Topics', 'intern')];
  setAnthropicClient({ messages: { stream: (body) => ({ finalMessage: async () => answerTo(body) }) } });
  for (const [title, keyword, url] of [
    ['Online MBA hub', 'online mba', 'https://degreebaba.com/online-mba/'], ['NMIMS Online MBA fees', 'nmims online mba fees', null], ['Online BBA hub', 'online bba', null],
    ['Is an online MBA valid', 'is online mba valid', null], ['Online MCA hub', 'online mca', null]
  ]) await addKbPage(t, null, { title, text: title, type: 'blog', keyword, url });
  ({ rows: universities } = await t.query('SELECT id, short_name AS "shortName", official_name AS "officialName", aliases, status FROM universities WHERE id <> 9001'));
});
after(async () => { setAnthropicClient(null); setRetryDelays(null); setGeminiRetryDelays(null); config.blogs.topics = false; await seo.close(); await gemini.close(); await t.close(); });
beforeEach(async () => {
  for (const table of ['blogs', 'blog_topic_keywords', 'blog_topic_searches', 'generation_logs', 'blog_topic_settings']) await t.query(`DELETE FROM ${table}`);
  await t.query('INSERT INTO blog_topic_settings (id, competitors) VALUES (1, $1)', [['rivalone.example', 'rivaltwo.example', 'rivalthree.example']]);
  forgetPages();
  config.blogs.topics = true;
  Object.assign(claude, { requests: [], problem: null });
  Object.assign(gemini, { decisions: [], failures: [], decide: () => ({ noul: 0.92, confidence: 0.95 }) });
  Object.assign(seo, {
    searches: [], pages: [], labs: [], failures: [], broken: [], sites: {}, around: () => [], having: () => null,
    google: () => ({ results: TOP, ask: ['Is it valid?'] }), page: () => ({ headings: ['The MBA', 'Validity'], words: 1800 })
  });
  Object.assign(config.dataForSeo, { login: 'team@example.test', password: 'test-dataforseo-password' });
});

const call = async (user, method, path, body) => {
  const r = await t.api(user, method, path, body);
  assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const page = (id) => call(senior, 'GET', `/api/blogs/topics/${id}`);
// Adds a topic and waits until its checks stop.
async function add(topic, keyword = '', reason = '') {
  const { blog } = await call(senior, 'POST', '/api/blogs', { topic, keyword, reason });
  await settled(blog.id);
  return blog.id;
}
async function settled(id) {
  for (let i = 0; i < 400; i++) {
    const { research } = await page(id);
    if (!research.running && (research.finishedAt || research.problem)) return research;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('the checks never stopped');
}
const blogOf = async (id) => (await call(senior, 'GET', `/api/blogs/${id}`)).blog;
const list = () => call(senior, 'GET', '/api/blogs/topics');
const row = (rows, name) => rows.find(r => r.topic.toLowerCase() === name.toLowerCase());

// ---------------------------------------------------------------- comparing keywords

const KNOWN = [
  ...Array.from({ length: 200 }, (_, i) => `online mba in subject${i}`), ...Array.from({ length: 60 }, (_, i) => `online bba in subject${i}`), ...Array.from({ length: 20 }, (_, i) => `college${i} online mba fees`),
  'is online mba valid', 'phd after mba', 'online mca syllabus'
];
const known = comparison(KNOWN, (text) => {
  const named = [['nmims', 'nmims'], ['nmims', 'narsee monjee'], ['amity', 'amity'], ['sikkim manipal', 'sikkim manipal']].filter(([, name]) => text.includes(name));
  return { ids: named.map(([id]) => id), words: named.map(([, name]) => name).join(' ') };
});
const alike = (a, b) => known.overlap(known.read(a), known.read(b));

test('the same question in other words has the same key, another question hasn\'t', () => {
  for (const same of ['Online MBA fees', 'fees of online mba in India', 'online mba fee 2027', 'What is the cost of an online MBA?', 'online M.B.A. fees 2027-28']) assert.equal(keywordKey(same), keywordKey('online mba fees'), same);
  assert.notEqual(keywordKey('phd after mba'), keywordKey('mba after phd'));
  assert.notEqual(keywordKey('online mba'), keywordKey('online bba'));
  assert.equal(keywordKey('M.Sc fees'), keywordKey('msc fee'));
  assert.equal(keywordKey('the of in'), 'the of in', 'never empty');
  assert.notEqual(keywordKey('the of in'), keywordKey('for a'));
});

test('two keywords are alike by their telling words: "online" says little, "fees" a lot, and an MBA is no BBA', () => {
  assert.equal(alike('online mba fees', 'online mba fees'), 1);
  assert.ok(alike('online mba for government employees', 'online mba') < 0.4);
  assert.ok(alike('is online mba valid for phd', 'phd after mba') < 0.6);
  assert.ok(alike('online mba fees', 'online bba fees') < 0.6);
  assert.ok(alike('mba online', 'online mba in india') === 1);
});

test('keywords about another program or university are another topic, however many words they share', () => {
  const apart = (a, b) => known.apart(known.read(a), known.read(b));
  for (const [a, b] of [
    ['online mba for government employees', 'online bba for government employees'], ['phd after mba', 'mba after bba'], ['online mba for housewives', 'online executive mba for housewives'],
    ['nmims online mba review', 'amity online mba review'], ['online mba fees', 'nmims online mba fees'], ['manipal online mba', 'sikkim manipal online mba']
  ]) {
    assert.ok(apart(a, b), `${a} / ${b}`);
    assert.ok(alike(a, b) <= 0.5, `${a} / ${b}`);
  }
  for (const [a, b] of [['phd after online mba', 'online mba valid for phd'], ['online mba for teachers', 'online degree for teachers'], ['nmims mba fees', 'fees of online mba at nmims'], ['online mba', 'mba vs pgdm']]) assert.ok(!apart(a, b), `${a} / ${b}`);
  const rows = ['mba', 'bba', 'mca'].flatMap((name, i) => [`online ${name} for government employees`, `${name} online for government employee in india`].map((keyword, j) => ({ keyword, volume: 900 - i * 100 - j, core: null })));
  assert.deepEqual(clustersOf(rows, known).map(c => [c.primary.keyword, c.others.length]), [['online mba for government employees', 1], ['online bba for government employees', 1], ['online mca for government employees', 1]]);
});

test('one university under two names is the same one', () => {
  assert.equal(alike('narsee monjee mba fees', 'nmims mba fees'), 1);
  assert.equal(alike('nmims mba fees', 'nmims mba fees'), 1);
  assert.ok(alike('narsee monjee mba fees', 'nmims online mba fees') > 0.8);
  assert.ok(alike('narsee monjee mba fees', 'nmims bba syllabus') < 0.5, 'the name alone doesn\'t make them alike');
  assert.ok(alike('narsee monjee mba fees', 'amity mba fees') <= 0.5);
  const lists = [{ id: 1, shortName: 'NMIMS Online', officialName: 'NMIMS Centre for Distance and Online Education', aliases: ['NMIMS', 'Narsee Monjee'], status: 'active' }];
  assert.deepEqual(universitiesIn('Narsee Monjee MBA fees', lists), { ids: [1], words: 'narsee monjee' });
  assert.deepEqual(universitiesIn('MBA fees', lists), { ids: [], words: '' });
});

test('keywords that one blog can answer are one topic, and the most searched one is its primary keyword', () => {
  const rows = [
    ['online mba for govt staff', 90], ['online mba for government employees', 1900], ['mba online for government employee', 320], ['online mba syllabus', 800], ['is mba for government employees online', 50], ['online bba fees', 700]
  ].map(([keyword, volume]) => ({ keyword, volume, core: keyword === 'online mba for govt staff' ? 'online mba for government employees' : null }));
  const clusters = clustersOf(rows, known);
  assert.deepEqual(clusters.map(c => c.primary.keyword), ['online mba for government employees', 'online mba syllabus', 'online bba fees', ]);
  assert.deepEqual(clusters[0].others.map(k => k.keyword), ['mba online for government employee', 'online mba for govt staff', 'is mba for government employees online']);
  const [primary] = clusters.map(c => c.primary);
  const many = withWords(Array.from({ length: 9 }, (_, i) => ({ keyword: `online mba for government employees ${2025 + i}`, volume: 100 - i, core: null })), known);
  assert.deepEqual(supporting(primary, many, known).map(k => k.role), ['secondary', 'secondary', 'secondary'], 'a few of them only');
});

test('the score: many searches, low difficulty, competitors that rank, and a fit with our pages', () => {
  const weights = { volume: 30, difficulty: 25, competitors: 15, fit: 30 };
  assert.equal(scoreOf({ volume: 5000, difficulty: 0, competitors: 4, fit: 1 }, weights).score, 100);
  assert.equal(scoreOf({ volume: 10, difficulty: 100, competitors: 0, fit: 0 }, weights).score, 0);
  assert.equal(scoreOf({ volume: 1900, difficulty: 24, competitors: 4, fit: 1 }, weights).score, 89);
  const unknown = scoreOf({ volume: null, difficulty: null, competitors: 0, fit: 1 }, weights);
  assert.deepEqual([unknown.score, unknown.parts.volume, unknown.parts.difficulty], [43, 0, 0.5]);
  assert.equal(scoreOf({ volume: 5000, difficulty: 90, competitors: 0, fit: 0 }, { volume: 100, difficulty: 0, competitors: 0, fit: 0 }).score, 100, 'the Admin decides what counts');
  assert.equal(fitOf({ relevance: 1, overlap: 0.3, taken: false }), 1);
  assert.ok(fitOf({ relevance: 1, overlap: 0.9, taken: false }) < 0.5);
  assert.equal(fitOf({ relevance: 1, overlap: 1, taken: true }), 0);
  const about = { programs: ['MBA', 'BBA', 'MCA'], namesUniversity: false };
  assert.deepEqual(['online mba fees', 'mba fees', 'distance degree', 'ugc rules', 'best running shoes', 'python course online', 'mg university online'].map(k => relevanceOf(k, about)), [1, 0.8, 1, 0.4, 0, 0.6, 0.6]);
  // Real searches with "online" or "certificate" in them that aren't about studying.
  assert.deepEqual(['ec online', 'uppcl online', 'puc certificate online', 'experience certificate'].map(k => relevanceOf(k, about)), [0, 0, 0, 0]);
});

test('our closest pages: first those that share telling words, then those close in meaning. Only the same question is taken', () => {
  const pages = ['online mba', 'is online mba valid', 'online mca syllabus'].map((keyword, i) => ({ id: i + 1, keyword, ...known.read(keyword), key: keywordKey(keyword) }));
  const same = compareWithPages('Is an online MBA valid in India?', { pages, known });
  assert.deepEqual([same.taken, same.overlap, same.closest[0]], [true, 1, { id: 2, overlap: 100, same: true }]);
  const other = compareWithPages('study leave for teachers', { pages, alike: [3, 1], known });
  assert.deepEqual([other.taken, other.closest.map(c => c.id)], [false, [3, 1]]);
});

test('who counts as a competitor: not we, not universities, not what the Admin ignores', () => {
  const settings = { competitors: ['rivalone.example'], otherSites: true, ignored: ['.ac.in', 'youtube.com'] };
  const kind = siteSorter(settings, universities);
  for (const site of ['shiksha.com', 'careers360.com', 'collegedunia.com', 'collegedekho.com', 'getmyuni.com', 'upgrad.com', 'simplilearn.com', 'distanceeducationschool.com', 'universitykart.com', 'rivaltwo.example']) assert.equal(kind(site), 'other', site);
  for (const site of ['degreebaba.com', 'staging.degreebaba.com', 'onlinenmims.com', 'amityonline.com', 'onlinemanipal.com', 'lpuonline.com', 'ugc.ac.in', 'm.youtube.com', 'not a site']) assert.equal(kind(site), null, site);
  assert.equal(kind('blog.rivalone.example'), 'named');
  assert.equal(siteSorter({ ...settings, otherSites: false }, universities)('shiksha.com'), null);
  assert.deepEqual(['https://www.Site.com/blog?x', '.ac.in', 'site', 'two words.com', ''].map(siteName), ['site.com', '.ac.in', '', '', '']);
});

// ---------------------------------------------------------------- a person's own topic

test('a topic that someone adds goes through all five checks, and its keywords are filled in', async () => {
  seo.having = (keyword) => (keyword === GOVERNMENT[0] ? { own: GOVERNMENT, rows: [['best online mba for government employees', 300, 20], ['online mba for government employees fees', 90, 15], ['online bba', 9000, 50]] } : null);
  seo.around = () => [['mba for government employees', 260, 22, 'commercial', GOVERNMENT[0]]];
  const id = await add('Online MBA for government staff', GOVERNMENT[0], 'Counsellors hear this every week');

  const blog = await blogOf(id);
  const { research, threshold } = blog.topicChecks;
  assert.deepEqual([research.problem, threshold, !!research.finishedAt], [null, 60, true]);
  assert.equal(blog.topic, 'Online MBA for government staff', 'a person\'s topic keeps its name');
  assert.deepEqual(blog.keywords[0], { role: 'primary', keyword: GOVERNMENT[0] });
  assert.ok(blog.keywords.some(k => k.keyword === 'mba for government employees' && k.role === 'secondary'), 'what Google counts as the same');
  assert.ok(!blog.keywords.some(k => k.keyword === 'online bba'));
  const { keywords, google, pages, decision, angles } = research.steps;
  assert.deepEqual([keywords.primary.volume, keywords.primary.difficulty, keywords.primary.intent], [1900, 24, 'informational']);
  assert.deepEqual(google.competitors.map(c => [c.site, c.named, c.position]), [['rivalone.example', true, 1], ['shiksha.com', false, 2], ['rivalthree.example', true, 6]]);
  assert.deepEqual([google.results.length, google.questions, google.length], [7, ['Is it valid?'], { from: 1800, to: 1800 }]);
  assert.ok(!google.pages, 'what\'s on the other pages isn\'t sent to the browser');
  assert.equal(pages.taken, false);
  assert.ok(pages.closest.length >= 1 && pages.score > 60);
  assert.deepEqual(decision, { probability: 0.92, confidence: 0.95 });
  assert.deepEqual([angles.angles.length, angles.gap, angles.reason], [3, ANGLES.gap, ANGLES.reason]);

  const [asked] = gemini.decisions;
  assert.deepEqual([asked.model, asked.questions.answer.type], ['gemini-decision-2', 'noul']);
  assert.match(asked.questions.answer.instructions, /^Is this worth writing for DegreeBaba/);
  for (const told of [/Counsellors hear this/, /Searches a month in India: 1,900/, /rivalone\.example at position 1/, /Main keyword: online mba/]) assert.match(asked.input, told);
  assert.match(claude.requests[0].prompt, /"written_by": ?"a person"/);
  assert.deepEqual(seo.labs.map(l => [l.lab, l.location_code, l.language_code]), [['keyword_suggestions', 2356, 'en'], ['keyword_ideas', 2356, 'en']]);
  const labs = 2 * 0.012 + 4 * 0.00012, serp = 0.004 + 6 * 0.00015, decided = 800 * 0.1 / 1e6, written = (2000 * 4 + 500 * 20) / 1e6;
  assert.ok(Math.abs(blog.costInr / config.usdToInrRate - (labs + serp + decided + written)) < 1e-5, 'all of it is in the blog\'s cost');

  const { topics } = await list();
  const shown = row(topics, 'Online MBA for government staff');
  assert.deepEqual([shown.addedBy, shown.keyword, shown.numbers.volume, shown.named, shown.others, shown.score, shown.taken, shown.finished], ['Senior Topics', GOVERNMENT[0], 1900, 2, 1, pages.score, false, true]);
  assert.equal((await call(senior, 'GET', '/api/blogs')).blogs.length, 1, 'and it\'s on the board');
});

test('without a keyword, the one that people use for it is picked', async () => {
  seo.around = () => [['online mba after 10 years experience', 720, 21], ['online mba', 40000, 70], ['mba after 10 years', 20, 10]];
  const id = await add('Online MBA after 10 years of experience');
  assert.equal((await blogOf(id)).keywords[0].keyword, 'online mba after 10 years experience');
  // Nothing close: the topic itself is looked up.
  const other = await add('Study leave rules for school teachers!');
  assert.equal((await blogOf(other)).keywords[0].keyword, 'study leave rules for school teachers');
  assert.equal(seo.searches.at(-1).keyword, 'study leave rules for school teachers');
});

test('when we have a page with the same main keyword it\'s "Skip", and no angles are paid for. A Senior can approve it anyway', async () => {
  const id = await add('NMIMS online MBA cost', 'cost of nmims online mba');
  const { steps } = (await page(id)).research;
  assert.deepEqual([steps.pages.taken, steps.pages.closest[0].title, steps.pages.closest[0].same], [true, 'NMIMS Online MBA fees', true]);
  assert.deepEqual([steps.angles.angles, claude.requests.length], [[], 0]);
  assert.equal(row((await list()).topics, 'NMIMS online MBA cost').taken, true);
  const { version } = await blogOf(id);
  const saved = await call(senior, 'PUT', `/api/blogs/${id}`, { version, changes: { angle: 'What it costs with EMI' } });
  assert.equal((await call(senior, 'POST', `/api/blogs/${id}/actions`, { action: 'approve_topic', version: saved.version })).blog.stage, 'topic_approved');
});

test('after a problem it goes on where it was, and nothing is paid for twice', async () => {
  seo.failures = [null, null, [402, 40200]];
  const id = await add('Online MBA for government staff', GOVERNMENT[0]);
  const before = (await page(id)).research;
  assert.match(before.problem, /run out of credit/);
  assert.deepEqual([Object.keys(before.steps), before.stopped, seo.labs.length], [['keywords'], false, 2]);
  await call(senior, 'POST', `/api/blogs/topics/${id}/check`, {});
  const after = await settled(id);
  assert.ok(after.finishedAt);
  assert.equal(seo.labs.length, 2);

  // A fault of its own counts: after three tries a person has to say so.
  claude.problem = Object.assign(new Error('bad request'), { status: 400 });
  const other = await add('Online MBA for nurses', 'online mba for nurses');
  for (let i = 0; i < 3; i++) await findTopics();
  const stuck = (await page(other)).research;
  assert.deepEqual([stuck.stopped, claude.requests.length], [true, 1 + 3]);
  assert.ok(stuck.problem);
  claude.problem = null;
  await call(senior, 'POST', `/api/blogs/topics/${other}/check`, {});
  assert.ok((await settled(other)).finishedAt);
});

test('another keyword is checked from the beginning, and what the person typed stays', async () => {
  const id = await add('Online MBA for nurses', 'online mba for nurses');
  const { version } = await blogOf(id);
  const keywords = [{ keyword: 'mba for doctors', role: 'primary' }, { keyword: 'mba for dentists', role: 'secondary' }];
  await call(senior, 'PUT', `/api/blogs/${id}`, { version, changes: { keywords } });
  await call(senior, 'POST', `/api/blogs/topics/${id}/check`, { fresh: true });
  assert.equal((await settled(id)).keyword, 'mba for doctors');
  assert.deepEqual((await blogOf(id)).keywords.map(k => k.keyword), ['mba for doctors', 'mba for dentists']);
});

test('another keyword gets its own supporting keywords, in place of the ones that the last check filled in', async () => {
  seo.having = (keyword) => ({ own: [keyword, 300, 20], rows: [[`${keyword} fees`, 100, 20]] });
  const id = await add('Online MBA for nurses', 'online mba for nurses');
  const before = await blogOf(id);
  assert.ok(before.keywords.some(k => k.keyword === 'online mba for nurses fees'));
  const typed = { keyword: 'mba for dentists', role: 'secondary' };
  const keywords = [{ keyword: 'Online MCA for teachers?', role: 'primary' }, ...before.keywords.filter(k => k.role !== 'primary'), typed];
  await call(senior, 'PUT', `/api/blogs/${id}`, { version: before.version, changes: { keywords } });
  await call(senior, 'POST', `/api/blogs/topics/${id}/check`, { fresh: true });
  assert.equal((await settled(id)).keyword, 'online mca for teachers');
  const now = (await blogOf(id)).keywords.map(k => k.keyword);
  assert.ok(now.includes('online mca for teachers fees') && now.includes(typed.keyword), now.join(', '));
  assert.ok(!now.some(keyword => keyword.includes('nurses')), now.join(', '));
  assert.equal(asSearch('Online MCA for teachers?'), 'online mca for teachers', 'the page sees that it\'s the same keyword');
});

test('a check has begun when the page hears back', async () => {
  const id = await add('Online MBA for nurses', 'online mba for nurses');
  const { research } = await call(senior, 'POST', `/api/blogs/topics/${id}/check`, { fresh: true });
  assert.deepEqual([research.running, research.finishedAt], [true, null]);
  await settled(id);
  const { blog } = await call(senior, 'POST', '/api/blogs', { topic: 'Online MBA for pilots', keyword: '' });
  assert.equal(blog.topicChecks.research.running, true);
  await settled(blog.id);
});

test('what was paid for and lost is tried three times at most', async () => {
  seo.failures = [null, [402, 40200], null, [402, 40200], null, [402, 40200]];
  const id = await add('Online MBA for nurses', 'online mba for nurses');
  for (let i = 0; i < 4; i++) await findTopics();
  assert.deepEqual([(await page(id)).research.stopped, seo.labs.length], [true, 6]);
  assert.deepEqual([{ kind: 'unavailable', paid: true }, { kind: 'unavailable', paid: false }, { kind: 'key' }, { kind: 'refused' }].map(countsAsTry), [true, false, false, true]);
});

test('a change that someone makes during the checks isn\'t written over', async () => {
  config.dataForSeo.password = '';
  const { blog } = await call(senior, 'POST', '/api/blogs', { topic: 'Online MBA for nurses', keyword: 'online mba for nurses' });
  config.dataForSeo.password = 'test-dataforseo-password';
  seo.having = () => {
    // While DataForSEO is asked. The stand-in answers after that.
    changing ??= t.query(`UPDATE blogs SET version = version + 1, keywords = '[{"keyword":"mine","role":"primary"}]' WHERE id = ${blog.id}`);
    return { own: ['online mba for nurses', 300, 20], rows: [['online mba for nurses fees', 100, 20]] };
  };
  let changing = null;
  assert.equal(await researchTopic(blog.id), 'finished');
  await changing;
  assert.deepEqual((await blogOf(blog.id)).keywords.map(k => k.keyword), ['mine']);
});

test('when the day\'s limit is reached, a topic is still added, and its checks wait without costing anything', async () => {
  const real = config.limits.aiDailyBudgetUsd;
  config.limits.aiDailyBudgetUsd = 0.001;
  await t.query("INSERT INTO generation_logs (draft_id, page_type, field_key, attempt_number, model, prompt, facts_json, style_version, output, output_tokens) VALUES ('x', 'course', 'f', 1, 'dataforseo', '', '[]', '', '', 5000)");
  try {
    const id = await add('Online MBA for nurses', 'online mba for nurses');
    assert.match((await page(id)).research.problem, /limit for AI costs is reached/);
    assert.equal((await t.api(senior, 'POST', `/api/blogs/topics/${id}/check`, {})).status, 429);
    assert.equal(seo.labs.length + seo.searches.length + claude.requests.length, 0);
    config.limits.aiDailyBudgetUsd = real;
    assert.match(await findTopics(), /looked into: 1 of 1/, 'the job goes on with it the next day');
    assert.ok((await page(id)).research.finishedAt);
  } finally {
    config.limits.aiDailyBudgetUsd = real;
  }
});

test('a server without DataForSEO\'s login leaves it to the job. Only one of them works on a topic', async () => {
  config.dataForSeo.password = '';
  const { blog } = await call(senior, 'POST', '/api/blogs', { topic: 'Online MBA for nurses', keyword: '' });
  assert.deepEqual([blog.topicChecks.here, blog.topicChecks.research.running, blog.topicChecks.research.problem], [false, false, null]);
  config.dataForSeo.password = 'test-dataforseo-password';
  const claimed = await claimTopic(blog.id, { run: 'someone', until: '2999-01-01T00:00:00Z' });
  assert.equal(claimed.blog.id, blog.id);
  assert.equal(await researchTopic(blog.id), null);
  assert.equal((await t.api(senior, 'POST', `/api/blogs/topics/${blog.id}/check`, { fresh: true })).body.research.running, true);
  assert.equal(seo.labs.length, 0);
  await t.query("UPDATE blog_topics SET busy_until = '2000-01-01T00:00:00Z'");
  await findTopics();
  assert.ok((await page(blog.id)).research.finishedAt, 'one that was left behind is free after a while');
});

test('switched off, a topic is added as before, and nothing is looked up', async () => {
  config.blogs.topics = false;
  const { blog } = await call(senior, 'POST', '/api/blogs', { topic: 'Online MBA for nurses', keyword: 'online mba for nurses' });
  assert.deepEqual([blog.topicChecks.on, blog.topicChecks.research], [false, null]);
  for (const path of [`/api/blogs/topics/${blog.id}/check`, '/api/blogs/topics/searches']) assert.equal((await t.api(senior, 'POST', path, {})).status, 409);
  assert.equal(await findTopics(), '');
  const { on, topics } = await list();
  assert.deepEqual([on, topics.length, topics[0].lookedInto, topics[0].keyword], [false, 1, false, 'online mba for nurses']);
  assert.equal(seo.labs.length, 0);
});

// ---------------------------------------------------------------- the search

// What the websites are found with, for the tests of a whole search.
function someKeywords() {
  seo.sites = {
    'rivalone.example': [[...GOVERNMENT, 'informational', null, 3], ['online mba syllabus', 800, 30], ['nmims online mba fees', 1300, 22], ['rival one reviews', 900, 5], ['best running shoes', 9000, 10], ['online mba for nobody', 5, 1]],
    'rivalthree.example': [[...GOVERNMENT, 'informational', null, 8], ['online mba syllabus', 800, 30]],
    'shiksha.com': [['online mba for government employees fees', 320, 12], [...GOVERNMENT, 'informational', null, 14], ['online mba for dentists', 700, 20]]
  };
  seo.around = (seed) => (seed === 'online mba' ? [['online mba for defence personnel', 400, 15], ['nmims online login', 5000, 10, 'navigational']] : []);
}
const settingsNow = async (changes) => {
  const { settings } = await call(admin, 'GET', '/api/blogs/topics/settings');
  return (await call(admin, 'PUT', '/api/blogs/topics/settings', { ...settings, ...changes })).settings;
};

test('a search: competitors\' keywords and those around our words become topics, each one looked into', async () => {
  someKeywords();
  await settingsNow({ seeds: ['online mba'] });
  const { search } = await call(senior, 'POST', '/api/blogs/topics/searches', {});
  assert.deepEqual([search.askedBy, search.finishedAt, search.running], ['Senior Topics', null, false]);
  assert.equal(await findTopics(), 'The search for topics is finished.');

  const { topics, search: done } = await list();
  assert.deepEqual(topics.map(row => row.keyword).sort(), ['nmims online mba fees', 'online mba for defence personnel', GOVERNMENT[0], 'online mba syllabus'].sort());
  assert.ok(topics.every(row => row.finished && !row.addedBy && isShown(row)));
  assert.deepEqual([done.finishedAt !== null, done.topics, done.ready, done.chosen.topics], [true, 4, 4, 4]);
  const taken = topics.find(row => row.keyword === 'nmims online mba fees');
  assert.deepEqual([taken.topic, taken.taken], ['NMIMS online MBA fees', true], 'one that we have a page for says so');
  assert.equal(topics.at(-1).id, taken.id, 'and is the last one');

  const best = topics.find(row => row.keyword === GOVERNMENT[0]);
  assert.deepEqual([best.topic, best.named, best.others], [ANGLES.topic, 2, 1]);
  const blog = await blogOf(best.id);
  assert.equal(blog.created_by_name, 'Content Studio');
  assert.ok(blog.topicChecks.research.found);
  assert.ok(blog.keywords.some(k => k.keyword === 'online mba for government employees fees'), 'what the other websites are found with joins in');
  const third = blog.topicChecks.research.steps.google.competitors.find(c => c.site === 'rivalthree.example');
  assert.deepEqual([third.position, third.url], [6, 'https://blog.rivalthree.example/a'], 'Google\'s own top 10 goes first');
  assert.ok(!topics.some(row => row.keyword === 'online mba for dentists'), 'but makes no new topics');

  const ranked = seo.labs.filter(l => l.lab === 'ranked_keywords');
  assert.deepEqual(ranked.map(l => [l.target, l.limit]), [['rivalone.example', 1000], ['rivaltwo.example', 1000], ['rivalthree.example', 1000], ['shiksha.com', 500]]);
  assert.deepEqual(ranked[0].filters, [['keyword_data.search_intent_info.main_intent', '=', 'informational'], 'and', ['ranked_serp_element.serp_item.relative_url', 'like', '%/blog%']]);
  assert.deepEqual(ranked[3].filters, [['keyword_data.search_intent_info.main_intent', '=', 'informational'], 'and', [['keyword_data.keyword', 'like', '%online%'], 'or', ['keyword_data.keyword', 'like', '%distance%']]]);
  assert.equal(seo.searches.length, 4, 'one look at Google for each topic');
});

test('found topics aren\'t on the board before they\'re approved. What a search suggested once, or someone rejected, doesn\'t come again', async () => {
  someKeywords();
  await call(admin, 'POST', '/api/blogs/topics/searches', {});
  await findTopics();
  const board = await call(senior, 'GET', '/api/blogs');
  assert.deepEqual([board.blogs.length, board.foundTopics, board.autoTopics], [0, 3, true]);
  assert.ok(board.costThisMonthInr > 0);
  const { topics } = await list();
  const act = async (id, action, more = {}) => call(senior, 'POST', `/api/blogs/${id}/actions`, { action, version: (await blogOf(id)).version, ...more });
  const good = topics.find(r => r.keyword === GOVERNMENT[0]);
  await call(senior, 'PUT', `/api/blogs/${good.id}`, { version: (await blogOf(good.id)).version, changes: { angle: angleText(ANGLES.angles[0]) } });
  await act(good.id, 'approve_topic');
  await act(topics.find(r => r.keyword === 'online mba syllabus').id, 'reject_topic', { message: 'Too broad' });
  const after = await call(senior, 'GET', '/api/blogs');
  assert.deepEqual([after.blogs.map(b => b.stage).sort(), after.foundTopics], [['rejected', 'topic_approved'], 1]);

  const spent = claude.requests.length;
  await call(admin, 'POST', '/api/blogs/topics/searches', {});
  await findTopics();
  const again = await list();
  assert.deepEqual([again.search.topics, again.topics.length, claude.requests.length], [0, 1, spent]);
  assert.match(searchLine(again.search).text, /^Last search .* · \d+ keywords checked · 0 suggested$/);
});

test('a search that stops goes on after its last step, and no step is paid for twice', async () => {
  someKeywords();
  await call(admin, 'POST', '/api/blogs/topics/searches', {});
  assert.match(await findTopics({ runMs: 0 }), /goes on at a later run/);
  assert.equal(seo.labs.length, 0);
  // The second website's request fails, because the balance is used up.
  seo.failures = [null, [402, 40200]];
  assert.match(await findTopics(), /run out of credit/);
  let { search } = await list();
  assert.match(search.problem, /run out of credit/);
  assert.deepEqual([search.stopped, searchLine(search).busy], [false, true]);
  // Then Google can't be looked at.
  seo.failures = [null, null, [402, 40200]];
  await findTopics();
  ({ search } = await list());
  assert.equal(search.chosen.topics, 3);
  assert.equal(search.ready, 0);
  assert.ok((await list()).topics.every(topic => !isShown(topic)), 'half-known topics aren\'t shown');
  assert.equal(await findTopics(), 'The search for topics is finished.');
  const asked = seo.labs.filter(l => l.lab === 'ranked_keywords').map(l => l.target);
  assert.deepEqual(asked, ['rivalone.example', 'rivaltwo.example', 'rivaltwo.example', 'rivalthree.example', 'shiksha.com'], 'only the one that failed is asked again');
  assert.deepEqual((await list()).topics.map(topic => topic.finished), [true, true, true]);
});

test('of a website with many keywords, only the part that failed is asked again', async () => {
  await settingsNow({ competitors: ['rivalone.example'] });
  seo.sites = { 'rivalone.example': Array.from({ length: 1200 }, (_, i) => [`hostel rules number${i}`, 10, 10]) };
  await askForSearch(null);
  seo.failures = [null, [402, 40200]];
  assert.match(await findTopics(), /run out of credit/);
  assert.equal(await findTopics(), 'The search for topics is finished.');
  assert.deepEqual(seo.labs.map(l => l.offset), [0, 1000, 1000]);
  assert.equal((await list()).search.chosen.keywords, 1200);
});

test('a found topic can be checked once more after its search, and stays on the list meanwhile', async () => {
  someKeywords();
  await askForSearch(null);
  await findTopics();
  const { id } = (await list()).topics[0];
  config.dataForSeo.password = '';
  await call(senior, 'POST', `/api/blogs/topics/${id}/check`, { fresh: true });
  const waiting = (await list()).topics.find(topic => topic.id === id);
  assert.deepEqual([waiting.finished, isShown(waiting)], [false, true]);
  config.dataForSeo.password = 'test-dataforseo-password';
  assert.match(await findTopics(), /looked into: 1 of 1/);
  assert.ok((await page(id)).research.finishedAt);
});

test('a search that was cut off three times says so, and a person can have it go on', async () => {
  someKeywords();
  await askForSearch(null);
  await t.query("UPDATE blog_topic_searches SET tries = 3, busy_run = 'gone', busy_until = '2000-01-01T00:00:00Z'");
  assert.equal(await findTopics(), '');
  const { search } = await list();
  assert.deepEqual([search.stopped, search.problem], [true, 'The search was stopped halfway.']);
  assert.match(searchLine(search).problem, /stopped halfway/);
  await call(senior, 'POST', '/api/blogs/topics/searches', {});
  assert.equal(await findTopics(), 'The search for topics is finished.');
});

test('one search at a time, by Seniors and the Admin, and only with something to look at', async () => {
  assert.equal((await t.api(intern, 'POST', '/api/blogs/topics/searches', {})).status, 403);
  assert.equal((await t.api(intern, 'GET', '/api/blogs/topics')).status, 403);
  const first = (await call(senior, 'POST', '/api/blogs/topics/searches', {})).search;
  assert.equal((await call(admin, 'POST', '/api/blogs/topics/searches', {})).search.id, first.id);
  await settingsNow({ competitors: [], seeds: [] });
  const { status, body } = await t.api(admin, 'POST', '/api/blogs/topics/searches', {});
  assert.deepEqual([status, /nothing to look at/.test(body.error)], [409, true]);
});

test('the search is repeated at the start of each month in India, once a person has started the first one', async () => {
  const last = { askedAt: '2027-01-05T10:00:00Z', finishedAt: '2027-01-05T11:00:00Z' };
  const on = { monthly: true };
  assert.equal(isMonthlyDue(null, on, new Date('2027-02-01T00:00:00Z')), false);
  assert.equal(isMonthlyDue(last, on, new Date('2027-01-31T18:00:00Z')), false);
  assert.equal(isMonthlyDue(last, on, new Date('2027-01-31T18:31:00Z')), true, 'it\'s February in India');
  assert.equal(isMonthlyDue(last, { monthly: false }, new Date('2027-02-10T00:00:00Z')), false);
  assert.equal(isMonthlyDue({ ...last, finishedAt: null }, on, new Date('2027-02-10T00:00:00Z')), false);

  assert.equal(await findTopics(), '', 'nobody has started one');
  await t.query("INSERT INTO blog_topic_searches (asked_at, finished_at) VALUES ('2020-01-01T00:00:00Z', '2020-01-01T01:00:00Z')");
  assert.equal(await findTopics(), 'The search for topics is finished.');
  assert.equal((await list()).search.askedBy, null);
  assert.equal(await findTopics(), '', 'and only once');
});

// ---------------------------------------------------------------- the settings

test('the Admin sets what\'s looked at and how topics are scored', async () => {
  for (const user of [senior, intern]) assert.equal((await t.api(user, 'GET', '/api/blogs/topics/settings')).status, 403);
  const first = (await call(admin, 'GET', '/api/blogs/topics/settings')).settings;
  assert.deepEqual([first.competitors, first.seeds, first.threshold, first.topicsPerSearch, first.monthly, first.updatedAt], [['rivalone.example', 'rivaltwo.example', 'rivalthree.example'], [], 60, 50, true, null]);
  const saved = await settingsNow({ competitors: ['https://www.RivalOne.example/blog', 'rivalone.example', ''], seeds: [' Online  MBA ', 'distance bba'], ignored: ['.AC.in'], threshold: 70, monthly: false });
  assert.deepEqual([saved.competitors, saved.seeds, saved.ignored, saved.threshold, saved.monthly, saved.updatedBy], [['rivalone.example'], ['online mba', 'distance bba'], ['.ac.in'], 70, false, 'Admin Topics']);
  for (const [changes, problem] of [
    [{ competitors: ['not a website'] }, /can't be used/], [{ competitors: ['degreebaba.com'] }, /can't be used/], [{ competitors: ['.com'] }, /can't be used/],
    [{ competitors: Array.from({ length: 11 }, (_, i) => `site${i}.com`) }, /at most 10/], [{ seeds: ['a<b'] }, /can't be used/],
    [{ threshold: 30 }, /from 50 to 95/], [{ topicsPerSearch: 0 }, /from 1 to 200/], [{ topicsPerSearch: 201 }, /from 1 to 200/], [{ weights: { volume: 0, difficulty: 0, competitors: 0, fit: 0 } }, /has to count/],
    [{ weights: { volume: 101, difficulty: 0, competitors: 0, fit: 0 } }, /from 0 to 100/], [{ monthly: 'yes' }, /true or false/]
  ]) {
    const { status, body } = await t.api(admin, 'PUT', '/api/blogs/topics/settings', { ...saved, ...changes });
    assert.equal(status, 400, JSON.stringify(changes));
    assert.match(body.error, problem);
  }
  assert.equal((await t.api(senior, 'POST', '/api/blogs/topics/competitors', { site: 'shiksha.com' })).status, 403);
  await call(admin, 'POST', '/api/blogs/topics/competitors', { site: 'shiksha.com' });
  await call(admin, 'POST', '/api/blogs/topics/competitors', { site: 'shiksha.com' });
  assert.deepEqual((await call(admin, 'GET', '/api/blogs/topics/settings')).settings.competitors, ['rivalone.example', 'shiksha.com']);
  assert.equal((await t.api(admin, 'POST', '/api/blogs/topics/competitors', { site: 'degreebaba.com' })).status, 400);
});

test('what a search costs at most is said beforehand', () => {
  const settings = { competitors: ['a', 'b', 'c'], seeds: new Array(10).fill('x'), otherSites: true, topicsPerSearch: 50 };
  assert.equal(Math.round(searchPriceUsd(settings) * 96), 431);
  assert.equal(Math.round(searchPriceUsd({ ...settings, topicsPerSearch: 200 }) * 96), 942);
});

// ---------------------------------------------------------------- what the screens say

test('worth writing, unsure or skip: by the probability and the Admin\'s line, and always skip for a keyword that we have', () => {
  assert.deepEqual([0.92, 0.6, 0.596, 0.594, 0.4, 0.39].map(probability => verdictOf({ probability, taken: false }, 60)), ['worth', 'worth', 'worth', 'unsure', 'unsure', 'skip']);
  assert.equal(verdictOf({ probability: 0.65, taken: false }, 70), 'unsure');
  assert.equal(verdictOf({ probability: 0.99, taken: true }, 60), 'skip');
  assert.equal(verdictOf({ probability: null, taken: null }, 60), null);
  assert.deepEqual(decisionOf({ probability: 0.56, confidence: 0.5, taken: false }, 60), { verdict: 'unsure', text: 'Unsure · 56%', sure: false });
});

test('the list and the topic page say where things are, in words', () => {
  assert.deepEqual([rankingLine(2, 1), rankingLine(0, 3), rankingLine(0, 0)], ['2 named, 1 other', '3 others', 'None']);
  assert.equal(angleText({ title: 'Will it help?', description: 'Five doubts.' }), 'Will it help? Five doubts.');
  assert.equal(angleText({ title: 'A guide', description: 'For staff.' }), 'A guide. For staff.');
  assert.equal(waitingLine({ lookedInto: false }, { on: true }).text, 'Not checked');
  assert.equal(waitingLine({ lookedInto: true, running: true, doing: 'Asking the decision model' }, { on: true }).text, 'Asking the decision model…');
  assert.equal(searchLine(null).text, 'No search so far');
  assert.match(searchLine({ askedAt: '2027-01-05T10:00:00Z', finishedAt: null, running: false, chosen: null, topics: 0 }).text, /^The search starts within 15 minutes/);
  const steps = { keywords: { primary: { keyword: 'online mba', volume: 1900, difficulty: null } }, google: { competitors: [{ site: 'a.com', named: true }, { site: 'b.com', named: false }] } };
  const lines = stepLines({ steps, running: true }, 60);
  assert.deepEqual(lines.map(l => l.state), ['done', 'done', 'now', 'later', 'later']);
  assert.deepEqual([lines[0].line, lines[1].line], ['“online mba”: 1,900 searches a month, difficulty not known', 'a.com, 1 other site rank for it']);
  assert.equal(asTopic('nmims online mba fees', new Map([['mba', 'MBA'], ['nmims', 'NMIMS']])), 'NMIMS online MBA fees');
});

test('an open list costs the database next to nothing while nothing changes', async () => {
  await add('Online MBA for nurses', 'online mba for nurses');
  await list();
  t.resetStats();
  await list();
  assert.ok(t.stats.bytes < 6000, `${t.stats.bytes} bytes`);
  assert.ok((await getTopic((await list()).topics[0].id)).finishedAt);
});
