// Text of a blog that other websites have, too (server/ai/blogCopies.js): what Copyscape finds, which drafts it's asked about,
// what the Admin sets, and what each search costs. Copyscape, Claude and Gemini are stand-ins.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '@tiptap/pm/model';
import { startTestApp } from './helpers/testApp.js';
import { startCopyscape } from './helpers/copyscapeStub.js';
import { startGemini } from './helpers/geminiStub.js';
import { config } from '../server/config.js';
import { draftBlogs } from '../server/blogDrafting/run.js';
import { __setCopyscapeRetryDelaysForTests as setRetryDelays } from '../server/integrations/copyscape.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';
import { copiesLine } from '../src/blogs/boardRules.js';
import { copiesNow, ruleLine } from '../src/blogs/copies.js';
import { copyscapeNow, copyscapePrice } from '../src/config/blogs.js';

const COPIED = 'The university sends every learner a printed study kit, a login for the library and the date of the first live class within ten days of the payment.';
const SHORT = 'Ask for the refund rules in writing before you pay the first instalment.';
const OWN = 'Most people who study next to a job plan their evenings first. Look at three normal weeks and count the free hours. Then ask the university how long one unit takes, and see if the two fit.';
const BODY = `<p>${OWN}</p><h2>After you pay</h2><p>${COPIED.replace('printed', '<strong>printed</strong>')}</p><p>${SHORT}</p>`;
const GUIDE = { url: 'https://www.guide.example.test/kit?a=1', title: 'What is in\nthe kit', has: [COPIED, SHORT] };
const FORUM = { url: 'https://forum.example.test/kit', title: 'Forum', has: [COPIED] };
const passage = (text) => ({ text: text.slice(0, -1), words: text.split(' ').length });

let t, gemini, copyscape, admin, senior, second, intern;
let seniors = 0;
before(async () => {
  t = await startTestApp();
  gemini = await startGemini();
  copyscape = await startCopyscape();
  config.gemini.apiKey = 'test-gemini-key';
  setRetryDelays([1, 1]);
  admin = await t.createUser('Admin Copies', 'admin');
  [second, intern] = [await t.createUser('Second Copies', 'senior'), await t.createUser('Intern Copies', 'intern')];
  setAnthropicClient({
    messages: {
      stream: ({ output_config: { format } }) => ({
        finalMessage: async () => ({
          content: [{ type: 'text', text: JSON.stringify(format.schema.properties.claims ? { claims: [] } : { links: [] }) }], stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 }
        })
      })
    }
  });
});
after(async () => { setAnthropicClient(null); setRetryDelays(null); await copyscape.close(); await gemini.close(); await t.close(); });
const timeoutMs = config.limits.copyscapeTimeoutMs;
const budgetUsd = config.limits.aiDailyBudgetUsd;
beforeEach(async () => {
  await t.query('DELETE FROM blogs');
  await t.query('DELETE FROM generation_logs');
  senior = await t.createUser(`Senior Copies ${++seniors}`, 'senior'); // one person may only ask 10 times in 5 minutes
  await t.query("UPDATE blog_settings SET copyscape_rule = 'first_month', copyscape_limit = 15, updated_by_user_id = NULL, updated_at = NULL");
  Object.assign(copyscape, { searches: [], pages: [GUIDE, FORUM], failures: [] });
  Object.assign(config.copyscape, { username: 'team', apiKey: 'test-copyscape-key' });
  config.blogs.drafting = true;
  config.limits.copyscapeTimeoutMs = timeoutMs;
  config.limits.aiDailyBudgetUsd = budgetUsd;
});

const get = async (id) => (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
const onBoard = async (id) => (await t.api(senior, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id);
const save = async (id, changes) => assert.equal((await t.api(senior, 'PUT', `/api/blogs/${id}`, { version: (await get(id)).version, changes })).status, 200);
async function blogIn(stage, { body = BODY, faq = [] } = {}) {
  const { rows } = await t.query(`
    INSERT INTO blogs (topic, angle, stage, title, body, faq, senior_user_id, created_by_user_id) VALUES ('Study kits', 'For people who work', $1, 'What happens after you pay', $2, $3::jsonb, $4, $4) RETURNING id
  `, [stage, body, JSON.stringify(faq), senior.id]);
  return rows[0].id;
}
const search = async (id, { user = senior, version } = {}) => t.api(user, 'POST', `/api/blogs/${id}/copies`, { version: version ?? (await get(id)).version });
async function searched(id) {
  const r = await search(id);
  assert.equal(r.status, 202, JSON.stringify(r.body));
  for (let i = 0; i < 200; i++) {
    const { body } = await t.api(senior, 'GET', `/api/blogs/${id}/copies`);
    if (!body.check.running) return body;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('It never ended.');
}
const daysAgo = (days) => `${new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 19)}Z`;
// A draft that was checked by itself then, with this much copied text, or (null) wasn't picked.
async function earlierDraft(days, percent) {
  const id = await blogIn('rejected');
  const steps = percent === null ? [['pick', { check: false }]] : [['pick', { check: true }], ['copies', { words: 100, percent, passages: [], matches: [] }]];
  for (const [step, result] of steps) {
    await t.query('INSERT INTO blog_drafting_steps (blog_id, round, step, result, finished_at) VALUES ($1, 1, $2, $3::jsonb, $4)', [id, step, JSON.stringify(result), daysAgo(days)]);
  }
}

// ---------------------------------------------------------------- the button
test('copied text is found with its websites, and what it cost is in the blog\'s cost', async () => {
  config.blogs.drafting = false; // the button is there while the drafts are switched off
  copyscape.pages.push({ url: 'https://degreebaba.com/kit/', title: 'Ours', has: [COPIED] });
  const id = await blogIn('senior_review', { faq: [{ question: 'And then?', answer: 'This answer stays here.' }] });
  assert.deepEqual([(await get(id)).copies, (await onBoard(id)).copied_percent], [null, null]);

  const { check, costInr } = await searched(id);
  assert.equal(check.problem, null);
  assert.deepEqual(check.result, {
    words: 81, percent: 51, passages: [passage(COPIED), passage(SHORT)],
    matches: [
      { title: 'What is in the kit', url: GUIDE.url, percent: 51, passages: [passage(COPIED), passage(SHORT)] },
      { title: 'Forum', url: FORUM.url, percent: 35, passages: [passage(COPIED)] }
    ]
  });
  const [{ t: sent, ...asked }] = copyscape.searches;
  assert.deepEqual(asked, { e: 'UTF-8', f: 'json', o: 'csearch', c: '10', i: 'degreebaba.com', l: '1.00' });
  assert.equal(sent, [OWN, 'After you pay', COPIED, SHORT].join('\n'), 'the text, without the FAQ');

  assert.equal(costInr.toFixed(2), (0.03 * config.usdToInrRate).toFixed(2));
  assert.equal((await get(id)).costInr, costInr);
  assert.equal((await t.api(admin, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id).costInr, costInr);
});

test('the board says how much it was, and when nobody knows any more', async () => {
  const id = await blogIn('senior_review');
  const { check } = await searched(id);
  assert.deepEqual(copiesLine(await onBoard(id)), { text: 'Copyscape 51%', look: true });
  await save(id, { title: 'Another title', seo_title: 'SEO', faq: [{ question: 'New?', answer: 'Yes.' }] });
  assert.equal((await get(id)).body_key, check.textKey);
  assert.equal(copiesLine(await onBoard(id)).look, true, 'only the text is searched for');
  assert.equal((await t.api(admin, 'PUT', '/api/blogs/settings', { copyscape: { rule: 'every', limit: 51 } })).status, 200);
  assert.deepEqual(copiesLine(await onBoard(id)), { text: 'Copyscape 51%', look: false }, 'the limit was raised');
  await save(id, { body: `<p>${OWN}</p>` });
  assert.deepEqual(copiesLine(await onBoard(id)), { text: 'Copyscape 51%, changed since', look: false });
  assert.equal(copiesLine({}), null);
});

test('a text that nobody has is clean, and a website that can\'t be read still counts', async () => {
  copyscape.pages = [];
  const id = await blogIn('senior_review');
  assert.deepEqual((await searched(id)).check.result, { words: 81, percent: 0, passages: [], matches: [] });
  const social = { url: 'https://social.example.test/post', title: 'A post', has: [SHORT], login: true };
  copyscape.pages = [social, { ...FORUM, closed: true }, { url: 'javascript:alert(1)//x', title: 'Not a website', has: [SHORT] }];
  assert.deepEqual((await searched(id)).check.result, {
    words: 81, percent: 35, passages: [passage(COPIED)],
    matches: [
      { title: 'Forum', url: FORUM.url, percent: 35, passages: [passage(COPIED)] },
      { title: 'A post', url: social.url, percent: 16, passages: [passage(SHORT)] }
    ]
  });
});

test('who may have a blog searched for, and when', async () => {
  const id = await blogIn('senior_review');
  const { version } = await get(id);
  assert.equal((await search(id, { user: intern, version })).status, 403);
  assert.equal((await t.api(intern, 'GET', `/api/blogs/${id}/copies`)).status, 403);
  assert.equal((await search(id, { user: second, version: version + 1 })).body.code, 'changed_elsewhere');
  config.limits.aiDailyBudgetUsd = 0.02;
  await searched(id);
  assert.equal((await search(id)).status, 429, 'it counts towards the day\'s limit');
  config.limits.aiDailyBudgetUsd = budgetUsd;
  config.copyscape.apiKey = '';
  assert.match((await search(id)).body.error, /isn't connected/);
  assert.equal((await get(id)).copyscape.ready, false);
  assert.equal(copyscape.searches.length, 1);
});

test('a search that failed keeps what was found, and says why', async () => {
  const id = await blogIn('senior_review');
  await searched(id);
  copyscape.failures = ['No credits remaining'];
  const { check, costInr } = await searched(id);
  assert.deepEqual([check.problem, check.result.percent], ['The Copyscape account has run out of credit.', 51]);
  assert.equal(costInr.toFixed(2), (0.03 * config.usdToInrRate).toFixed(2), 'only the one that worked');
  copyscape.failures = [503, 503, 503];
  assert.match((await searched(id)).check.problem, /busy \(503\)/);
  copyscape.failures = ['Something new'];
  assert.match((await searched(id)).check.problem, /refused the request: Something new/);
  copyscape.failures = [503];
  assert.equal((await searched(id)).check.problem, null, 'asked again after a moment');
  assert.equal(copyscape.searches.length, 1 + 1 + 3 + 1 + 2);
});

// ---------------------------------------------------------------- the drafts
test('a draft is checked before the Senior gets it, once', async () => {
  const id = await blogIn('checks');
  assert.equal((await draftBlogs()).finished, 1);
  const { stage, copies, body_key, copyscape: { firstAt, ...status } } = await get(id);
  assert.deepEqual([stage, copies.result.percent, copies.textKey], ['senior_review', 51, body_key]);
  assert.ok(firstAt);
  assert.deepEqual([status.often, status.checked, status.over], ['every', 1, 1]);
  assert.equal((await onBoard(id)).copied_over, true);
  await draftBlogs();
  assert.equal(copyscape.searches.length, 1);
});

test('without a login, drafts are written without it', async () => {
  config.copyscape.username = '';
  const id = await blogIn('checks');
  await draftBlogs();
  const { stage, copies } = await get(id);
  assert.deepEqual([stage, copies, copyscape.searches.length], ['senior_review', null, 0]);
  assert.equal((await t.query("SELECT 1 FROM blog_drafting_steps WHERE step IN ('pick', 'copies')")).rows.length, 0, 'and don\'t count for the rule');
});

test('without credit or with a wrong login, the draft waits, says why, and goes on by itself', async () => {
  const id = await blogIn('checks');
  for (let i = 0; i < 5; i++) {
    copyscape.failures = ['No credits remaining'];
    await draftBlogs();
  }
  const { stage, drafting } = await get(id);
  assert.deepEqual([stage, drafting.stopped], ['checks', false]);
  assert.match(drafting.problem, /run out of credit/);
  config.copyscape.apiKey = 'wrong';
  await draftBlogs();
  assert.match((await get(id)).drafting.problem, /didn't accept the login/);
  config.copyscape.apiKey = 'test-copyscape-key';
  await draftBlogs();
  assert.equal((await get(id)).stage, 'senior_review');
});

test('while Copyscape can\'t be reached, the draft waits and goes on by itself', async () => {
  const { baseUrl } = config.copyscape;
  await (await startCopyscape()).close(); // so the address it was at has nobody now
  const id = await blogIn('checks');
  for (let i = 0; i < 4; i++) await draftBlogs();
  const { drafting } = await get(id);
  assert.match(drafting.problem, /couldn't be reached \(ECONNREFUSED\)/);
  assert.equal(drafting.stopped, false);
  config.copyscape.baseUrl = baseUrl;
  await draftBlogs();
  assert.equal((await get(id)).stage, 'senior_review');
});

test('when the answer never comes, it isn\'t asked without end: that may cost money', async () => {
  config.limits.copyscapeTimeoutMs = 50;
  copyscape.failures = new Array(20).fill('silence');
  const id = await blogIn('checks');
  for (let i = 0; i < 6; i++) await draftBlogs();
  const { drafting } = await get(id);
  assert.match(drafting.problem, /didn't answer in time/);
  assert.equal(drafting.stopped, true);
  assert.ok(copyscape.searches.length <= 4, `${copyscape.searches.length} searches`);
});

test('after 30 clean days, 1 in 5 drafts is checked, and a person can still check the others', async () => {
  await earlierDraft(31, 15);
  await earlierDraft(3, 4);
  const id = await blogIn('checks');
  await draftBlogs();
  const { stage, copies, copyscape: status } = await get(id);
  assert.deepEqual([stage, copies.result, status.often], ['senior_review', { picked: false }, 'one_in_five']);
  assert.equal(copyscape.searches.length, 0);
  assert.equal(copiesLine(await onBoard(id)), null);
  assert.equal((await searched(id)).check.result.percent, 51);
  assert.equal((await get(id)).copyscape.over, 0, 'what a person had checked doesn\'t count for the rule');

  for (const days of [2, 2, 2]) await earlierDraft(days, null);
  const fifth = await blogIn('checks');
  await draftBlogs();
  assert.equal((await get(fifth)).copies.result.percent, 51);
});

test('one draft over the limit in the first 30 days, and every one is still checked', async () => {
  await earlierDraft(40, 16);
  await earlierDraft(3, 0);
  const id = await blogIn('checks');
  await draftBlogs();
  const { copies, copyscape: status } = await get(id);
  assert.deepEqual([copies.result.percent, status.often], [51, 'every']);
});

// ---------------------------------------------------------------- the Settings tab
test('only an Admin sees and changes the settings', async () => {
  for (const user of [senior, intern]) {
    assert.equal((await t.api(user, 'GET', '/api/blogs/settings')).status, 403);
    assert.equal((await t.api(user, 'PUT', '/api/blogs/settings', { copyscape: { rule: 'every', limit: 20 } })).status, 403);
  }
  const { settings } = (await t.api(admin, 'GET', '/api/blogs/settings')).body;
  assert.deepEqual([settings.copyscape.rule, settings.copyscape.limit, settings.updatedBy], ['first_month', 15, null]);
  for (const copyscape of [undefined, { rule: 'never', limit: 15 }, { rule: 'every', limit: 0 }, { rule: 'every', limit: 100 }, { rule: 'every', limit: 1.5 }, { rule: 'every', limit: '20' }]) {
    assert.equal((await t.api(admin, 'PUT', '/api/blogs/settings', { copyscape })).status, 400, JSON.stringify(copyscape));
  }
  const saved = (await t.api(admin, 'PUT', '/api/blogs/settings', { copyscape: { rule: 'one_in_five', limit: 20 } })).body.settings;
  assert.deepEqual([saved.copyscape.rule, saved.copyscape.limit, saved.copyscape.often, saved.updatedBy], ['one_in_five', 20, 'one_in_five', 'Admin Copies']);
  assert.ok(saved.updatedAt);
});

test('what the rule comes down to, in words, and what a search costs', () => {
  const firstAt = '2026-12-01T06:00:00Z';
  const on = (date, over = 0) => {
    const now = new Date(date);
    const status = { rule: 'first_month', firstAt, over };
    const often = copyscapeNow(status, now);
    return [often, ruleLine({ ...status, often }, now)];
  };
  assert.deepEqual(on('2026-12-31T05:59:00Z'), ['every', 'every draft until 31 Dec, then 1 in 5 if none is above the limit.']);
  assert.deepEqual(on('2026-12-31T06:00:00Z'), ['one_in_five', '1 in 5 drafts, because none was above the limit in the first 30 days.']);
  assert.deepEqual(on('2027-02-01T06:00:00Z', 1), ['every', 'every draft, because one was above the limit.']);
  assert.equal(copyscapeNow({ rule: 'first_month', firstAt: null, over: 0 }), 'every');
  assert.match(ruleLine({ rule: 'first_month', often: 'every', firstAt: null, over: 0 }), /counted from the first check/);
  assert.deepEqual(['every', 'one_in_five'].map(rule => ruleLine({ rule, often: rule, firstAt, over: 0 })), ['every draft.', '1 in 5 drafts.']);
  assert.deepEqual([0, 1, 200, 201, 300, 301, 1500].map(copyscapePrice), [0.03, 0.03, 0.03, 0.04, 0.04, 0.05, 0.16]);
});

// ---------------------------------------------------------------- in the editor
const schema = new Schema({ nodes: { doc: { content: 'block+' }, paragraph: { group: 'block', content: 'text*' }, table: { group: 'block', content: 'paragraph+' }, text: {} } });
const docOf = (...texts) => schema.node('doc', null, texts.map(text => schema.node('paragraph', null, [schema.text(text)])));

test('what a person rewrote is no copy any more, without a new search', () => {
  const passages = [{ text: COPIED.slice(0, -1), words: 28 }, { text: SHORT.slice(0, -1), words: 13 }];
  const found = { words: 81, percent: 51, passages, matches: [{ title: 'Guide', url: GUIDE.url, percent: 51, passages }, { title: 'Forum', url: FORUM.url, percent: 35, passages: [passages[0]] }, { title: 'Closed', url: 'https://closed.example.test/', percent: 5, passages: [] }] };
  const inDoc = (...texts) => {
    const doc = docOf(...texts);
    const { percent, look, matches } = copiesNow(found, doc, 15);
    return [percent, look, matches.map(m => [m.title, m.percent, m.at && doc.textBetween(m.at.from, m.at.to, ' ')])];
  };
  assert.deepEqual(inDoc(OWN, COPIED, SHORT), [51, true, [['Guide', 51, passages[0].text], ['Forum', 35, passages[0].text], ['Closed', 5, undefined]]]);
  assert.deepEqual(inDoc(OWN, SHORT), [16, true, [['Guide', 16, passages[1].text], ['Closed', 5, undefined]]]);
  assert.deepEqual(inDoc(OWN, 'Ask for the refund rules first.'), [0, false, [['Closed', 5, undefined]]]);
  const [percent, look, [[, , longest]]] = inDoc(OWN, COPIED.replace('login for the library', 'pass'));
  assert.deepEqual([percent, look, longest], [30, true, 'and the date of the first live class within ten days of the payment'], 'one phrase changed in the middle');
});
