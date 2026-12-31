// The links to our own pages that are suggested for a blog (server/ai/blogLinks.js): only pages that are live on WordPress,
// on words that are really in the text, and a dropped one never comes back by itself. Claude and Gemini are stand-ins;
// how a suggestion is shown and put in the text is in blogEditor.test.js.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { startGemini } from './helpers/geminiStub.js';
import { addKbPage, mbaOf } from './helpers/kbPages.js';
import { config } from '../server/config.js';
import { readLinks } from '../server/ai/blogLinks.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';
import { isOwnPage } from '../src/config/blogs.js';

// ---------------------------------------------------------------- Claude's answer
const SITE = 'https://degreebaba.com';
const page = (name, universityId = null, type = 'course') => ({ url: `${SITE}/${name}/`, title: name, type, universityId });
const line = (text, ...links) => ({ text, links: links.map(words => ({ words, href: 'https://example.test' })) });
const read = (links, { lines, pages = [page('nmims', 1), page('amity', 2), page('nmims-vs-amity', 2, 'blog'), page('mba-hub', null, 'category')], most = 6 }) => readLinks(
  { links: links.map(([words, id, number = 1]) => ({ line: number, words, page: id })) },
  { lines, pages, most, universitiesIn: words => [['NMIMS', 1], ['Amity', 2]].filter(([name]) => words.includes(name)).map(([, id]) => id) }
).map(l => [l.words, l.title]);

test('a suggested link is on words that are in the text, and that fit its page', () => {
  const lines = [line('The NMIMS Online MBA and an EMBA, or any online MBA.'), line('## NMIMS Online MBA fees'), line('Amity | NMIMS Online MBA | See UGC', 'See UGC'), line('It costs 500.')];
  assert.deepEqual(read([['NMIMS  Online MBA', 1]], { lines }), [['NMIMS Online MBA', 'nmims']]);
  for (const [why, link] of [
    ['not in the text', ['NMIMS Distance MBA', 1]], ['another line', ['any online MBA', 4, 3]], ['a heading', ['NMIMS Online MBA', 1, 2]], ['no such line', ['NMIMS', 1, 9]], ['no such page', ['NMIMS Online MBA', 9]],
    ['another university\'s page', ['NMIMS Online MBA', 2]], ['inside a longer word', ['an EMB', 4]], ['across two cells', ['Amity | NMIMS', 1, 3]],
    ['linked already', ['See UGC', 4, 3]], ['only a figure', ['500', 4, 4]], ['a whole sentence', ['The NMIMS Online MBA and an EMBA, or any online MBA', 1]]
  ]) assert.deepEqual(read([link], { lines }), [], why);
  assert.deepEqual(read([['NMIMS Online MBA', 3]], { lines }), [['NMIMS Online MBA', 'nmims-vs-amity']], 'a blog may be about several universities');
});

test('each page and each place is suggested once, and never more than asked for', () => {
  const lines = [line('The NMIMS Online MBA or the Amity Online MBA.'), line('Any online MBA. The NMIMS Online MBA, too.')];
  assert.deepEqual(read([['NMIMS Online MBA', 1], ['NMIMS Online MBA', 1, 2], ['NMIMS Online MBA', 3, 2], ['Online MBA', 4], ['Amity Online MBA', 2]], { lines }), [['NMIMS Online MBA', 'nmims'], ['Amity Online MBA', 'amity']]);
  assert.equal(read([['NMIMS Online MBA', 1], ['Amity Online MBA', 2]], { lines, most: 1 }).length, 1);
});

test('which addresses are our own', () => {
  for (const own of [`${SITE}`, `${SITE}/x/`, 'http://www.degreebaba.com/x', 'https://staging.degreebaba.com?p=1']) assert.ok(isOwnPage(own), own);
  for (const other of ['https://degreebaba.com.example.test/', 'https://notdegreebaba.com/', 'https://example.test/degreebaba.com/', 'mailto:a@degreebaba.com', '/x', undefined]) assert.ok(!isOwnPage(other), String(other));
});

// ---------------------------------------------------------------- on the server
const BODY = '<p>The <span data-locked="keyword">NMIMS Online MBA</span> is one choice, and an online MBA from Amity is another.</p>'
  + '<h2>Is it valid?</h2><p>Check if a university is UGC-entitled on the <a href="https://example.test/deb">official list</a> first. It costs INR 500.</p>';
const [NMIMS, AMITY, GUIDE, HUB] = ['nmims-online-mba', 'amity-online-mba', 'ugc-guide', 'online-mba'].map(name => `${SITE}/${name}/`);
const TITLES = { [NMIMS]: 'NMIMS Online MBA', [AMITY]: 'Amity Online MBA', [GUIDE]: 'How to check if a university is UGC-entitled', [HUB]: 'Online MBA' };

// What Claude suggests: [words, address] each. The pages and lines are looked up in the request itself.
const claude = {};
const tagIn = (text, name) => new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(text)[1];
async function answerTo(body) {
  const prompt = body.messages[0].content;
  if (prompt.includes('<facts>')) return say({ claims: [] });
  const [pages, lines] = [JSON.parse(tagIn(prompt, 'pages')), tagIn(prompt, 'blog').split('\n')];
  claude.requests.push({ body, prompt, pages, lines });
  await claude.waitFor;
  if (claude.stop) return { ...say({}), stop_reason: claude.stop };
  return say({ links: claude.links.map(([words, url]) => ({ line: lines.findIndex(l => l.includes(words)) + 1, words, page: pages.find(p => p.title === TITLES[url])?.id ?? 99 })) });
}
const say = (answer) => ({ content: [{ type: 'text', text: JSON.stringify(answer) }], stop_reason: 'end_turn', usage: { input_tokens: 5000, output_tokens: 500 } });
const ALL = [['NMIMS Online MBA', NMIMS], ['online MBA from Amity', AMITY], ['Check if a university is UGC-entitled', GUIDE]];

let t, gemini, senior, second, intern;
const ids = {};
before(async () => {
  t = await startTestApp();
  gemini = await startGemini();
  config.gemini.apiKey = 'test-gemini-key';
  [senior, second, intern] = [await t.createUser('Senior Links', 'senior'), await t.createUser('Second Senior', 'senior'), await t.createUser('Intern Links', 'intern')];
  setAnthropicClient({ messages: { stream: (body) => ({ finalMessage: () => answerTo(body) }) } });
  const [nmims, amity] = [await mbaOf(t, 'NMIMS'), await mbaOf(t, 'Amity')];
  ids.nmims = await addKbPage(t, nmims, { title: TITLES[NMIMS], text: 'The NMIMS online MBA.' });
  ids.amity = await addKbPage(t, amity, { title: TITLES[AMITY], text: 'The Amity online MBA.' });
  ids.guide = await addKbPage(t, null, { type: 'blog', title: TITLES[GUIDE], text: 'Is a university valid? Check the list.' });
  ids.hub = await addKbPage(t, null, { type: 'category', title: TITLES[HUB], text: 'Every online MBA.' });
});
after(async () => { setAnthropicClient(null); await gemini.close(); await t.close(); });
const setLive = async (urls) => {
  await t.query("UPDATE kb_pages SET wp_status = 'not_live', wp_url = NULL");
  for (const url of urls) await t.query("UPDATE kb_pages SET wp_status = 'live', wp_url = $1 WHERE title = $2", [url, TITLES[url]]);
};
beforeEach(async () => {
  Object.assign(claude, { requests: [], links: ALL, stop: null, waitFor: null });
  gemini.requests.length = 0;
  await setLive([NMIMS, AMITY, GUIDE]);
});

const get = async (id) => (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
const save = async (id, changes) => {
  const r = await t.api(senior, 'PUT', `/api/blogs/${id}`, { version: (await get(id)).version, changes });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};
async function blogInReview() {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic: 'NMIMS or Amity', keyword: 'nmims online mba' })).body.blog;
  await save(id, { angle: 'For people who work' });
  for (const action of ['approve_topic', 'start_writing']) {
    assert.equal((await t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action, version: (await get(id)).version })).status, 200);
  }
  await save(id, { title: 'Which online MBA to choose', body: BODY });
  return id;
}
async function whenDone(id, what = 'links') {
  for (let i = 0; i < 200; i++) {
    const { check } = (await t.api(senior, 'GET', `/api/blogs/${id}/${what}`)).body;
    if (!check.running) return check;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('It never ended.');
}
async function search(id, user = senior, what = 'links') {
  const r = await t.api(user, 'POST', `/api/blogs/${id}/${what}`, { version: (await get(id)).version });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  return whenDone(id, what);
}
const drop = (id, url, dropped = true, user = senior) => t.api(user, 'PUT', `/api/blogs/${id}/links/dropped`, { url, dropped });
const suggested = (check) => check.result.links.map(l => [l.words, l.url]);

test('live pages are suggested, and no others', async () => {
  const id = await blogInReview();
  assert.equal((await get(id)).links, null);
  claude.links = [...ALL, ['online MBA', HUB]];
  const check = await search(id);
  assert.equal(check.problem, null);
  assert.deepEqual(suggested(check), ALL);
  assert.equal(check.result.live, 3);
  assert.ok(check.result.links.every(l => l.live && !l.dropped));
  assert.deepEqual(check.result.links.map(l => l.type), ['course', 'course', 'blog']);

  const [{ body, prompt, pages, lines }] = claude.requests;
  assert.deepEqual(pages.map(p => p.title).sort(), [TITLES[AMITY], TITLES[GUIDE], TITLES[NMIMS]], 'Claude isn\'t even told about a page that isn\'t live');
  assert.ok(!prompt.includes(SITE), 'it answers with ids, so it can\'t make up an address');
  assert.deepEqual([lines[0].slice(0, 23), lines[1]], ['1. The NMIMS Online MBA', '2. ## Is it valid?']);
  assert.deepEqual([body.model, body.output_config.effort], ['claude-opus-5-6', 'medium']);
  const now = await get(id);
  assert.equal(now.body, BODY, 'the text is only changed by a person');
  assert.ok(now.costInr > 0);
});

test('while none of our pages is live, nothing is asked and nothing paid', async () => {
  await setLive([]);
  const id = await blogInReview();
  assert.deepEqual((await search(id)).result, { links: [], live: 0 });
  assert.deepEqual([claude.requests.length, gemini.requests.length, (await get(id)).costInr], [0, 0, 0]);
});

test('a dropped link stays dropped, and an accepted one isn\'t suggested twice', async () => {
  const id = await blogInReview();
  await search(id);
  const { status, body } = await drop(id, AMITY);
  assert.equal(status, 200);
  assert.deepEqual(body.check.result.links.map(l => l.dropped), [false, true, false]);
  await save(id, { body: BODY.replace('<span data-locked="keyword">NMIMS Online MBA</span>', `<a href="${NMIMS.slice(0, -1)}"><span data-locked="keyword">NMIMS Online MBA</span></a>`) });

  await setLive([NMIMS, AMITY, GUIDE, HUB]);
  claude.links = [...ALL, ['online MBA', HUB]];
  const again = await search(id);
  assert.deepEqual(claude.requests[1].pages.map(p => p.title).sort(), [TITLES[GUIDE], TITLES[HUB]], 'only what\'s new to choose from');
  assert.deepEqual(again.result.links.map(l => [l.url, l.dropped]), [[NMIMS, false], [AMITY, true], [GUIDE, false], [HUB, false]]);
  assert.equal((await drop(id, AMITY, false)).body.check.result.links[1].dropped, false, 'taken back');
  assert.equal((await drop(id, `${SITE}/other/`)).status, 404);
  assert.equal((await drop(id, AMITY, 'yes')).status, 400);
});

test('a page that was taken off WordPress is known to be', async () => {
  const id = await blogInReview();
  await search(id);
  await setLive([NMIMS]);
  assert.deepEqual((await get(id)).links.result.links.map(l => l.live), [true, false, false]);
  await t.query("UPDATE kb_pages SET status = 'removed' WHERE id = $1", [ids.nmims]);
  try {
    assert.equal((await get(id)).links.result.links[0].live, false);
  } finally {
    await t.query("UPDATE kb_pages SET status = 'indexed' WHERE id = $1", [ids.nmims]);
  }
});

test('accepting a link leaves the fact check as good as it was', async () => {
  const id = await blogInReview();
  const { textKey } = await search(id, second, 'fact-check');
  const linkTo = (url) => BODY.replace('NMIMS Online MBA</span>', `NMIMS </span><a href="${url}"><span data-locked="keyword">Online MBA</span></a>`);
  await save(id, { body: linkTo(NMIMS) });
  assert.equal((await get(id)).text_key, textKey);
  assert.equal((await t.api(senior, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id).text_changed, false);
  await save(id, { body: linkTo('https://example.test/') });
  assert.notEqual((await get(id)).text_key, textKey, 'a link to someone else may be a source');
  await save(id, { body: BODY.replace('INR 500', 'INR 600') });
  assert.notEqual((await get(id)).text_key, textKey);
});

test('one search at a time, and one that failed keeps what was found', async () => {
  const id = await blogInReview();
  let letGo;
  claude.waitFor = new Promise(resolve => { letGo = resolve; });
  const { version } = await get(id);
  const ask = () => t.api(second, 'POST', `/api/blogs/${id}/links`, { version });
  assert.equal((await ask()).body.check.running, true);
  assert.equal((await ask()).body.check.running, true);
  letGo();
  const first = await whenDone(id);
  assert.equal(claude.requests.length, 1);
  assert.equal(first.result.links.length, 3);
  claude.stop = 'max_tokens';
  const failed = await search(id, second);
  assert.match(failed.problem, /too long/);
  assert.deepEqual(suggested(failed), ALL);
});

test('who may look for links and drop them, and when', async () => {
  const id = await blogInReview();
  await search(id, second);
  const { version } = await get(id);
  assert.equal((await t.api(intern, 'POST', `/api/blogs/${id}/links`, { version })).status, 403);
  assert.equal((await t.api(intern, 'GET', `/api/blogs/${id}/links`)).status, 403);
  assert.equal((await drop(id, AMITY, true, intern)).status, 403);
  assert.equal((await t.api(second, 'POST', `/api/blogs/${id}/links`, { version: version - 1 })).body.code, 'changed_elsewhere');
  await save(id, { seo_title: 'x', meta_description: 'x', slug: `links-${id}` });
  assert.equal((await t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action: 'send_to_admin', version: version + 1 })).status, 200);
  assert.equal((await drop(id, AMITY)).status, 403, 'the Admin has it now');
});
