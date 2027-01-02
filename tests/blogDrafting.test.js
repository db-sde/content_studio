// Content Studio's own work on a blog (server/blogDrafting): small steps that are stored, so whatever stops it, no step
// is done (and paid for) twice, a blog is never drafted by two runs, and a problem is shown to the person. The steps
// themselves are stand-ins here; nothing calls an AI model.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { config } from '../server/config.js';
import { draftBlogs } from '../server/blogDrafting/run.js';
import { claimBlogToDraft, finishStage, finishStep, giveBack, startStep } from '../server/repositories/blogDraftingRepo.js';
import { KnowledgeBaseError } from '../server/kb/errors.js';
import { isoAfter } from '../server/utils/time.js';
import { MAX_DRAFTING_TRIES } from '../src/config/blogs.js';
import { draftingLine, waitsForUser, withWhom } from '../src/blogs/boardRules.js';

let t, intern, senior, otherSenior, admin;
before(async () => {
  t = await startTestApp();
  intern = await t.createUser('Intern Draft', 'intern');
  senior = await t.createUser('Senior Draft', 'senior');
  otherSenior = await t.createUser('Other Senior', 'senior');
  admin = await t.createUser('Admin Draft', 'admin');
});
after(async () => { await t.close(); });

let ran; // every step that ran: "3:outline"
let onStep; // what a test wants to happen in a step
beforeEach(async () => {
  await t.query('DELETE FROM blogs');
  await t.query('DELETE FROM generation_logs');
  ran = [];
  onStep = async () => {};
  config.blogs.drafting = true;
});

const step = (blog, name, doing, result) => ({
  name, doing,
  run: async () => {
    ran.push(`${blog.id}:${name}`);
    await onStep(name, { blog });
    return result;
  }
});
// An outline that decides how many sections there are, like the real one (server/blogDrafting/steps.js), then a check.
const drafting = [
  {
    stage: 'drafting', next: 'checks',
    steps: ({ blog, done }) => [
      step(blog, 'outline', 'Making the outline', { title: `About ${blog.topic}`, introduction: [], sections: [{ heading: 'One' }, { heading: 'Two' }] }),
      ...(done.outline?.sections || []).map((_, i, all) => step(blog, `part ${i + 1}`, `Writing, ${i + 1} of ${all.length}`, { html: '<p>Text.</p>' }))
    ],
    changes: ({ done }) => ({ title: done.outline.title, body: done.outline.sections.map((s, i) => `<h2>${s.heading}</h2>${done[`part ${i + 1}`].html}`).join('') })
  },
  { stage: 'checks', next: 'senior_review', steps: ({ blog }) => [step(blog, 'facts', 'Checking the facts', { checked: blog.body.length })], changes: () => ({}) }
];
const run = (options) => draftBlogs({ drafting, ...options });
const ALL = ['outline', 'part 1', 'part 2', 'facts'];

const get = async (id, user = senior) => (await t.api(user, 'GET', `/api/blogs/${id}`)).body.blog;
const onBoard = async (id, user = senior) => (await t.api(user, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id);
const act = async (id, action, user = senior) => t.api(user, 'POST', `/api/blogs/${id}/actions`, { action, version: (await get(id)).version });
const work = async (id) => (await t.query('SELECT * FROM blog_drafting WHERE blog_id = $1', [id])).rows[0];
async function readyTopic(topic = 'online MBAs') {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic, keyword: 'online mba' })).body.blog;
  await t.api(senior, 'PUT', `/api/blogs/${id}`, { version: 1, changes: { angle: 'Every rupee' } });
  return id;
}
async function approvedTopic(topic) {
  const id = await readyTopic(topic);
  assert.equal((await act(id, 'approve_topic')).status, 200);
  return id;
}
const spendToday = (usd) => t.query(`INSERT INTO generation_logs (draft_id, page_type, field_key, attempt_number, model, prompt, facts_json, style_version, output, input_tokens, output_tokens)
  VALUES ('someone', 'course', 'x', 1, 'claude-sonnet-5', '', '{}', 'v1', '', $1, 0)`, [usd * 500000]); // $2 per million

test('an approved topic becomes a draft that waits for the Senior', async () => {
  const id = await approvedTopic();
  const topicOnly = (await t.api(senior, 'POST', '/api/blogs', { topic: 'Nobody approved this' })).body.blog.id;
  assert.deepEqual(await run(), { finished: 1, log: 'Blogs drafted: 1.' });
  assert.deepEqual(ran, ALL.map(name => `${id}:${name}`));

  const blog = await get(id);
  assert.deepEqual([blog.stage, blog.title, blog.body, blog.drafting], ['senior_review', 'About online MBAs', '<h2>One</h2><p>Text.</p><h2>Two</h2><p>Text.</p>', null]);
  assert.deepEqual([blog.senior_name, blog.updated_by_name], ['Senior Draft', 'Content Studio']);
  assert.equal((await get(topicOnly)).stage, 'topic_suggested');
  assert.ok(waitsForUser(await onBoard(id), senior));

  assert.deepEqual(await run(), { finished: 0, log: '' }, 'nothing is left to do');
  assert.equal(ran.length, ALL.length);
});

test('an approved topic waits for Content Studio, but a person may still write it first', async () => {
  const id = await approvedTopic();
  const row = await onBoard(id);
  assert.deepEqual([waitsForUser(row, senior), withWhom(row, senior)], [false, 'Content Studio']);
  assert.equal((await act(id, 'start_writing')).body.blog.stage, 'senior_review');
  assert.deepEqual(await run(), { finished: 0, log: '' });
});

test('whoever approves a topic can write it: then Content Studio never starts on it, unless it\'s given the blog later', async () => {
  const id = await readyTopic();
  assert.equal((await get(id)).draftPriceInr, 129, 'what the page says it costs otherwise');
  const { blog } = (await act(id, 'approve_and_write')).body;
  assert.deepEqual([blog.stage, blog.senior_name], ['senior_review', 'Senior Draft']);
  assert.deepEqual(await run(), { finished: 0, log: '' });
  assert.deepEqual([ran.length, await work(id)], [0, undefined]);
  // The person didn't get to it. There's no text yet.
  const sent = await t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action: 'redraft', version: blog.version, message: 'No time for it' });
  assert.equal(sent.body.blog?.stage, 'drafting', JSON.stringify(sent.body));
  assert.equal((await run()).finished, 1);
  assert.deepEqual([(await get(id)).stage, (await get(id)).title], ['senior_review', 'About online MBAs']);

  const { id: unfinished } = (await t.api(senior, 'POST', '/api/blogs', { topic: 'No angle', keyword: 'online bba' })).body.blog;
  const refused = await act(unfinished, 'approve_and_write');
  assert.deepEqual([refused.status, /the angle/.test(refused.body.error)], [409, true]);
});

test('a blog that fails halfway shows why, and goes on after the last finished step', async () => {
  const id = await approvedTopic();
  let down = true;
  onStep = async (name) => { if (down && name === 'part 2') throw new KnowledgeBaseError('Claude is busy.', 'unavailable'); };
  assert.equal((await run()).log, 'Blogs not drafted, with a problem: 1.');
  assert.deepEqual((await get(id)).drafting, { stage: 'drafting', doing: '', problem: 'Claude is busy.', stopped: false });
  const row = await onBoard(id);
  assert.deepEqual([row.draft_problem, row.draft_stopped, withWhom(row, admin)], ['Claude is busy.', false, 'Content Studio']);
  assert.equal(draftingLine((await get(id)).drafting), 'Claude is busy. It\'s tried again by itself.');

  down = false;
  assert.equal((await run()).finished, 1);
  assert.deepEqual(ran.map(r => r.split(':')[1]), ['outline', 'part 1', 'part 2', 'part 2', 'facts'], 'nothing that worked was done again');
  assert.equal((await get(id)).drafting, null);
});

test('after a few tries it waits for a person, who can try again or write it', async () => {
  const id = await approvedTopic();
  onStep = async (name) => { if (name === 'part 1') throw new KnowledgeBaseError('Claude declined.', 'refused'); };
  for (let i = 0; i < MAX_DRAFTING_TRIES + 2; i++) await run();
  assert.equal(ran.filter(r => r.endsWith('part 1')).length, MAX_DRAFTING_TRIES, 'it doesn\'t go on paying for something that doesn\'t work');
  const row = await onBoard(id);
  assert.equal(row.draft_stopped, true);
  assert.deepEqual([waitsForUser(row, senior), waitsForUser(row, otherSenior), withWhom(row, admin)], [true, false, 'Senior Draft']);

  assert.equal((await t.api(intern, 'POST', `/api/blogs/${id}/drafting/try-again`, {})).status, 403);
  const again = await t.api(senior, 'POST', `/api/blogs/${id}/drafting/try-again`, {});
  assert.deepEqual([again.status, again.body.drafting.problem, again.body.drafting.stopped], [200, null, false]);
  await run();
  assert.equal(ran.filter(r => r.endsWith('part 1')).length, MAX_DRAFTING_TRIES + 1);

  assert.equal((await act(id, 'take_over', intern)).status, 403);
  const taken = await act(id, 'take_over', otherSenior);
  assert.deepEqual([taken.status, taken.body.blog.stage, taken.body.blog.senior_name], [200, 'senior_review', 'Other Senior']);
  assert.deepEqual([taken.body.blog.title, taken.body.blog.body], ['About online MBAs', '<h2>One</h2><h2>Two</h2>'], 'with what there is so far');
  onStep = async () => {};
  assert.deepEqual(await run(), { finished: 0, log: '' }, 'Content Studio leaves it alone from then on');
});

test('a web address that another blog took in the same moment is no problem', async () => {
  const first = await approvedTopic();
  await t.api(senior, 'PUT', `/api/blogs/${first}`, { version: (await get(first)).version, changes: { slug: 'online-mba' } });
  await act(first, 'start_writing');
  const id = await approvedTopic();
  const slugs = ['online-mba', 'online-mba-2'];
  const [writing, checks] = drafting;
  assert.equal((await run({ drafting: [{ ...writing, changes: () => ({ body: '<p>Text.</p>', slug: slugs.shift() }) }, checks] })).finished, 1);
  assert.equal((await get(id)).slug, 'online-mba-2');
});

test('while Claude can\'t be reached, or its account has no credit, a blog waits as long as it takes', async () => {
  const id = await approvedTopic();
  for (const kind of ['unavailable', 'key']) {
    onStep = async () => { throw new KnowledgeBaseError('No credit.', kind); };
    for (let i = 0; i < MAX_DRAFTING_TRIES + 1; i++) await run();
    assert.deepEqual((await get(id)).drafting, { stage: 'drafting', doing: '', problem: 'No credit.', stopped: false });
  }
  onStep = async () => {};
  assert.equal((await run()).finished, 1);
});

test('an error of our own is logged, and the person isn\'t shown its details', async () => {
  const id = await approvedTopic();
  onStep = async () => { throw new TypeError('x is not a function'); };
  const { error } = console;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try { await run(); } finally { console.error = error; }
  assert.match(logged.join('\n'), new RegExp(`drafting blog ${id}[^]*x is not a function`));
  assert.match((await get(id)).drafting.problem, /^Something went wrong in Content Studio/);
});

test('nobody can take, change or draft a blog that is being written', async () => {
  const id = await approvedTopic();
  let seen;
  onStep = async (name) => {
    if (name !== 'part 2') return;
    seen = await onBoard(id);
    assert.equal((await act(id, 'take_over')).status, 409);
    assert.equal((await act(id, 'start_writing')).status, 403);
    const { version } = await get(id);
    assert.equal((await t.api(senior, 'PUT', `/api/blogs/${id}`, { version, changes: { angle: 'Another' } })).status, 403);
    assert.deepEqual(await run(), { finished: 0, log: '' }, 'a second run of the job at the same time');
    await t.api(senior, 'POST', `/api/blogs/${id}/drafting/try-again`, {}); // nothing stopped, so nothing happens
  };
  assert.equal((await run()).finished, 1);
  assert.deepEqual([seen.stage, seen.doing, seen.draft_problem, seen.draft_stopped], ['drafting', 'Writing, 2 of 2', null, false]);
  assert.deepEqual(ran, ALL.map(name => `${id}:${name}`));
});

test('someone who still has the topic open is told that Content Studio started', async () => {
  const id = await approvedTopic();
  const { version } = await get(id);
  await run();
  const r = await t.api(senior, 'PUT', `/api/blogs/${id}`, { version, changes: { angle: 'Another' } });
  assert.deepEqual([r.status, r.body.error], [409, 'Content Studio changed this blog while you had it open.']);
});

test('a run that was ended from outside: the next one takes over, and the old one can\'t write any more', async () => {
  const id = await approvedTopic();
  const old = await claimBlogToDraft(id, { run: 'old', until: isoAfter(-1000) });
  assert.equal(old.blog.stage, 'drafting');
  onStep = async (name) => {
    if (name !== 'part 1') return;
    assert.equal(await startStep(id, { run: 'old', doing: 'x', until: isoAfter(1000) }), false);
    assert.equal(await finishStep(id, { run: 'old', round: 1, step: 'part 1', result: {} }), false);
    assert.equal(await finishStage(id, { run: 'old', version: old.blog.version, from: 'drafting', to: 'checks', changes: { title: 'Old' } }), null);
    await giveBack(id, { run: 'old', problem: 'Old' });
  };
  assert.equal((await run()).finished, 1);
  assert.equal((await get(id)).title, 'About online MBAs');
});

test('a blog that ends the job every time doesn\'t go on forever', async () => {
  const id = await approvedTopic();
  for (let i = 0; i < MAX_DRAFTING_TRIES; i++) assert.ok(await claimBlogToDraft(id, { run: `run ${i}`, until: isoAfter(-1000) }));
  assert.equal(await claimBlogToDraft(id, { run: 'one more', until: isoAfter(1000) }), null);
  assert.deepEqual(await run(), { finished: 0, log: '' });
  const { problem, stopped } = (await get(id)).drafting;
  assert.deepEqual([ran, stopped], [[], true]);
  assert.match(problem, /stopped several times/);
});

test('drafts stop before today\'s AI limit, so that the writers can go on, and carry on the next day', async () => {
  const [first, second] = [await approvedTopic('one'), await approvedTopic('two')];
  await spendToday(11); // of $15
  onStep = async (name, { blog }) => { if (name === 'part 1' && blog.id === first) await spendToday(2); };
  await t.query('UPDATE blogs SET stage = $2 WHERE id = $1', [second, 'topic_suggested']);
  assert.equal((await run()).log, 'Blogs waiting for a later run: 1.');
  const { drafting: state } = await get(first);
  assert.match(state.problem, /^Today's limit for AI costs is reached\./);
  assert.equal(state.stopped, false);
  assert.equal((await work(first)).tries, 0, 'that was nobody\'s fault');

  await t.query('UPDATE blogs SET stage = $2 WHERE id = $1', [second, 'topic_approved']);
  for (let i = 0; i < 5; i++) await run();
  assert.deepEqual(ran, [`${first}:outline`, `${first}:part 1`]);
  assert.equal((await get(second)).stage, 'topic_approved', 'nothing new is started');

  await t.query("UPDATE generation_logs SET created_at = '2026-01-01T00:00:00Z'"); // the next day
  onStep = async () => {};
  assert.equal((await run()).finished, 2);
  assert.equal(ran.filter(r => r === `${first}:part 1`).length, 1);
});

test('a run that takes too long stops between two steps, and the next one goes on', async () => {
  const id = await approvedTopic();
  onStep = () => new Promise(resolve => { setTimeout(resolve, 1050); });
  assert.equal((await run({ runMs: 1000 })).log, 'Blogs waiting for a later run: 1.');
  assert.deepEqual((await get(id)).drafting, { stage: 'drafting', doing: '', problem: null, stopped: false });
  assert.match(draftingLine((await get(id)).drafting), /next run/);
  onStep = async () => {};
  assert.equal((await run()).finished, 1);
  assert.deepEqual(ran, ALL.map(name => `${id}:${name}`));
});

test('several blogs in one run: a problem with one doesn\'t stop the others', async () => {
  const ids = [await approvedTopic('one'), await approvedTopic('two'), await approvedTopic('three')];
  onStep = async (name, { blog }) => { if (blog.id === ids[1]) throw new KnowledgeBaseError('No facts.', 'x'); };
  assert.deepEqual(await run(), { finished: 2, log: 'Blogs drafted: 2. Blogs not drafted, with a problem: 1.' });
  assert.deepEqual(await Promise.all(ids.map(async id => (await get(id)).stage)), ['senior_review', 'drafting', 'senior_review']);
});

// ---------------------------------------------------------------- switched off (BLOG_DRAFTING)
const SWITCHED_OFF = [409, 'Content Studio\'s own drafts and checks are switched off at the moment.'];
const answerTo = async (...request) => { const { status, body } = await t.api(...request); return [status, body.error]; };

test('switched off: an approved topic waits for a person, and nothing that costs money can be started', async () => {
  config.blogs.drafting = false;
  const id = await approvedTopic();
  assert.deepEqual(await run(), { finished: 0, log: '' });
  assert.deepEqual([ran, await work(id)], [[], undefined], 'the job doesn\'t even look at it');
  const row = await onBoard(id);
  assert.deepEqual([row.autoDrafts, waitsForUser(row, senior), waitsForUser(row, otherSenior), withWhom(row, admin)], [false, true, false, 'Senior Draft']);

  const { version, stage, autoDrafts } = (await act(id, 'start_writing')).body.blog;
  assert.deepEqual([stage, autoDrafts], ['senior_review', false]);
  const written = await t.api(senior, 'PUT', `/api/blogs/${id}`, { version, changes: { body: '<p>It costs INR 500.</p>' } });
  const now = { version: written.body.version };
  assert.deepEqual(await answerTo(senior, 'POST', `/api/blogs/${id}/fact-check`, now), SWITCHED_OFF);
  assert.deepEqual(await answerTo(senior, 'POST', `/api/blogs/${id}/links`, now), SWITCHED_OFF);
  assert.deepEqual(await answerTo(senior, 'POST', `/api/blogs/${id}/actions`, { ...now, action: 'redraft', message: 'Shorter' }), SWITCHED_OFF);
  const blog = await get(id);
  assert.deepEqual([blog.stage, blog.factCheck, blog.links], ['senior_review', null, null]);
});

test('switched off halfway: a person goes on with what is written so far', async () => {
  const id = await approvedTopic();
  onStep = async (name) => { if (name === 'part 2') throw new KnowledgeBaseError('Claude is busy.', 'unavailable'); };
  await run();
  config.blogs.drafting = false;
  ran = [];
  assert.deepEqual([await run(), ran], [{ finished: 0, log: '' }, []]);
  assert.deepEqual(await answerTo(senior, 'POST', `/api/blogs/${id}/drafting/try-again`, {}), SWITCHED_OFF);
  assert.ok(waitsForUser(await onBoard(id), senior));
  const taken = await act(id, 'take_over');
  assert.deepEqual([taken.status, taken.body.blog.stage, taken.body.blog.title], [200, 'senior_review', 'About online MBAs']);
});

test('switched off before Content Studio wrote a blog again: a person gets the text back as it was', async () => {
  const id = await approvedTopic();
  await run();
  const { version, body } = await get(id);
  assert.equal((await t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action: 'redraft', version, message: 'Shorter' })).status, 200);
  assert.equal((await act(id, 'take_over')).status, 409, 'not while Content Studio is about to write it');
  config.blogs.drafting = false;
  const taken = await act(id, 'take_over');
  assert.deepEqual([taken.status, taken.body.blog.stage, taken.body.blog.body], [200, 'senior_review', body]);
});

test('switched off during a run: that run goes on, and nobody gets the blog from under it', async () => {
  const id = await approvedTopic();
  onStep = async (name) => {
    if (name !== 'part 2') return;
    config.blogs.drafting = false;
    assert.equal((await get(id)).drafting.doing, 'Writing, 2 of 2');
    assert.equal((await act(id, 'take_over')).status, 409);
  };
  assert.equal((await run()).finished, 1);
  assert.equal((await get(id)).stage, 'senior_review');
});
