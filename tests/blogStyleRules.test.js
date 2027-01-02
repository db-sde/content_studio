// Learning how DegreeBaba writes, second part: "Find the rules" has Claude (a stand-in here) look for the rules behind the
// examples, and the Admin turns them on, keeps the old version, or goes back later. The rules are for blogs only: what's
// written for a page stays the same. Where the examples come from is in blogStyle.test.js.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { startTestApp } from './helpers/testApp.js';
import { config } from '../server/config.js';
import { writePart, writeRest } from '../server/ai/blogDraft.js';
import { buildSystemPrompt } from '../server/ai/blogSection.js';
import { rulesFrom } from '../server/ai/blogStyleRules.js';
import { generateAndEvaluateField } from '../server/ai/orchestrator.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';
import { clearStyleCache, getActiveStyle } from '../server/ai/styleEngine.js';
import { replaceStyleEdits } from '../server/repositories/blogStyleRepo.js';
import { addTopic } from '../server/repositories/blogsRepo.js';

const YOU = 'Speak to the reader as "you".';
const PICK = 'End with a clear pick for each kind of reader.';

test('each rule is new, changed or the same: none gets lost, and none is made up', () => {
  const now = ['Keep paragraphs to 3 sentences.', 'End with a summary.', 'Use short headings.'];
  const examples = [{ id: 11 }, { id: 12 }, { id: 13 }];
  assert.deepEqual(rulesFrom([
    { number: 0, rule: ` ${YOU} `, examples: [1, 2, 2, 9] },
    { number: 1, rule: 'keep paragraphs to 3 sentences', examples: [3] },
    { number: 2, rule: PICK, examples: [3] },
    { number: 0, rule: 'Never use a table.', examples: [] },
    { number: 7, rule: 'Use short headings', examples: [1] }
  ], { now, examples }), [
    { rule: now[0], state: 'same', examples: [13] },
    { rule: PICK, state: 'changed', was: now[1], examples: [13] },
    { rule: now[2], state: 'same', examples: [] },
    { rule: YOU, state: 'new', examples: [11, 12] }
  ]);
  assert.deepEqual(rulesFrom([{ number: 1, rule: 'Write long paragraphs.', examples: [] }], { now: now.slice(0, 1), examples }), [{ rule: now[0], state: 'same', examples: [] }], 'no change without an example');
});

// ---------------------------------------------------------------- on the server

const claude = { requests: [], rules: null };
const claudeError = (status, message) => Anthropic.APIError.generate(status, { type: 'error', error: { type: 'x', message } }, message, new Headers());
const REST = { faq: [], seo_titles: ['Fees'], meta_descriptions: ['What it costs.'], slug: 'fees', summary: '' };
const said = (text) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 500 } });
async function answerTo(body) {
  claude.requests.push(body);
  const asked = body.output_config?.format?.schema.properties;
  if (!asked) return said('<p>Text.</p>');
  if (!asked.rules) return said(JSON.stringify(REST));
  const rules = await claude.rules();
  if (rules instanceof Error) throw rules;
  return said(JSON.stringify({ rules }));
}

let t, intern, senior, admin;
before(async () => {
  t = await startTestApp();
  intern = await t.createUser('Intern Rules', 'intern');
  senior = await t.createUser('Senior Rules', 'senior');
  setAnthropicClient({ messages: { stream: (body) => ({ finalMessage: () => answerTo(body) }), create: answerTo } });
});
after(async () => { setAnthropicClient(null); await t.close(); });

let no = 0;
beforeEach(async () => {
  for (const table of ['blog_style_proposals', 'blogs', 'generation_logs WHERE id NOT IN (SELECT generation_log_id FROM evaluation_logs)']) await t.query(`DELETE FROM ${table}`);
  await t.query('DELETE FROM editorial_style_versions WHERE id > (SELECT min(id) FROM editorial_style_versions)');
  await t.query("UPDATE editorial_style_versions SET status = 'active'");
  clearStyleCache();
  Object.assign(claude, { requests: [], rules: () => [{ number: 0, rule: YOU, examples: [1, 2] }] });
  admin = await t.createUser(`Admin Rules ${++no}`, 'admin'); // each may ask only so often
});

const edit = (before, after, onlyFacts = false) => ({ part: 'body', before, after, onlyFacts });
const EDITS = [
  edit('Pursuing an online MBA enables professionals to grow.', 'An online MBA lets you study while you work.'),
  edit('Students can pay in four parts.', 'You can pay in four parts.'),
  edit('In conclusion, both offer benefits.', 'Pick the distance MBA if your company pays.'),
  edit('It costs INR 1,96,000.', 'It costs INR 2,10,000.', true)
];
async function blogWith(edits) {
  const id = await addTopic({ topic: `Topic ${++no}`, reason: '', keywords: [], userId: senior.id });
  await replaceStyleEdits(id, edits, senior.id);
  return id;
}
const style = async () => (await t.api(admin, 'GET', '/api/blogs/style')).body.style;
const leaveOut = async ({ id }) => assert.equal((await t.api(admin, 'PUT', `/api/blogs/style/examples/${id}`, { leftOut: true })).status, 200);
const ask = (user = admin) => t.api(user, 'POST', '/api/blogs/style/rules', {});
const decide = (id, decision, user = admin) => t.api(user, 'POST', `/api/blogs/style/proposals/${id}`, { decision });
async function whenFound() {
  for (let i = 0; i < 200; i++) {
    const { proposal } = (await t.api(admin, 'GET', '/api/blogs/style/proposal')).body;
    if (!proposal.running) return proposal;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('It never ended.');
}
async function find() {
  assert.equal((await ask()).status, 202);
  return whenFound();
}
const turnOn = async () => {
  const { id } = await find();
  assert.equal((await decide(id, 'turn_on')).status, 200);
  return id;
};
const afters = (examples) => examples.map(example => example.after);
const tagIn = (text, name) => new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(text)[1];

test('"Find the rules" shows Claude the examples that count, and only proposes what it answers', async () => {
  const id = await blogWith(EDITS);
  await leaveOut((await style()).examples[2]);
  const { priceInr, inUse } = await style();
  assert.ok(priceInr > 1 && priceInr < 100, `about ₹${priceInr}`);

  const started = await ask();
  assert.deepEqual([started.status, started.body.proposal.running, started.body.proposal.rules], [202, true, null]);
  const { rules, ...proposal } = await whenFound();
  const [first, second] = (await style()).examples;
  assert.deepEqual(rules, [{ rule: YOU, state: 'new', examples: [first.id, second.id] }]);
  assert.deepEqual(proposal, { id: proposal.id, running: false, problem: null, examples: 2, outdated: false });

  const [request, ...more] = claude.requests;
  assert.equal(more.length, 0);
  assert.deepEqual(JSON.parse(tagIn(request.messages[0].content, 'examples')), EDITS.slice(0, 2).map(({ before, after }, i) => ({ number: i + 1, blog: id, before, after })));
  assert.deepEqual((await t.query("SELECT field_key, output_tokens FROM generation_logs WHERE draft_id = 'blog_style'")).rows, [{ field_key: 'style_rules', output_tokens: 500 }], 'what it cost is counted');
  assert.deepEqual([(await style()).inUse, (await getActiveStyle()).blogRules], [inUse, []], 'nothing is turned on yet');

  await leaveOut(first);
  assert.equal((await style()).proposal.outdated, true);
});

test('only the Admin finds and decides, and only when there\'s something to learn from', async () => {
  assert.equal((await ask()).status, 409, 'no examples');
  await blogWith(EDITS);
  for (const user of [intern, senior]) {
    assert.deepEqual([(await ask(user)).status, (await decide(1, 'turn_on', user)).status, (await t.api(user, 'GET', '/api/blogs/style/proposal')).status], [403, 403, 403]);
  }
  config.blogs.drafting = false;
  try {
    assert.equal((await ask()).status, 409, 'what costs AI money is switched off');
  } finally { config.blogs.drafting = true; }
  assert.equal(claude.requests.length, 0);
  assert.equal((await decide(1, 'maybe')).status, 400);
  for (const id of [1, 'x']) assert.equal((await decide(id, 'turn_on')).status, 409);
});

// What Claude is told when it writes for a blog, and for a page.
const BLOG = { id: 1, topic: 'Fees', angle: 'Every rupee', keywords: [] };
const PARTS = { blog: BLOG, outline: { title: 'Fees', introduction: [], sections: [] }, material: { facts: [], disagreed: [], web: [], passages: [] } };
async function told(write) {
  claude.requests = [];
  await write();
  return claude.requests.map(({ system }) => (typeof system === 'string' ? system : system.map(part => part.text).join('\n')));
}
const toldForBlogs = async () => [
  ...await told(() => writePart({ ...PARTS, part: { heading: 'Fees', points: [], words: 100 }, written: [] })),
  ...await told(() => writeRest({ ...PARTS, body: '<p>Text.</p>' })),
  buildSystemPrompt(await getActiveStyle())
];
const toldForPages = () => told(() => generateAndEvaluateField({
  draftId: 'draft_1', pageType: 'university', fieldKey: 'seo_title', fieldLabel: 'SEO title', fieldInstructions: 'Write it.', outputFormat: 'plain-short', facts: { university_name: 'Test University' }
}));

test('a version that\'s turned on is followed by the next blog, and pages don\'t change', async () => {
  await blogWith(EDITS);
  await leaveOut((await style()).examples[2]);
  const [blogs, pages] = [await toldForBlogs(), await toldForPages()];
  const { id } = await find();
  const later = edit('One can apply online.', 'You apply online.');
  await blogWith([later]);
  const turned = await decide(id, 'turn_on');
  assert.equal(turned.status, 200, JSON.stringify(turned.body));

  const { inUse, proposal, lastTurnedOn, examples, counts } = turned.body.style;
  assert.deepEqual([inUse.number, inUse.rules, proposal, lastTurnedOn], [2, [YOU], null, { id, number: 2 }]);
  assert.deepEqual(afters(examples), [later.after], 'only what Claude didn\'t read is still new');
  assert.deepEqual(counts, { examples: 1, leftOut: 0, blogs: 1, factFixes: 0 });

  const blogsNow = await toldForBlogs();
  assert.equal(blogsNow.length, 3);
  blogsNow.forEach((text, i) => {
    assert.ok(!blogs[i].includes(YOU) && text.includes(`\n- ${YOU}\n`), text);
    assert.ok(text.indexOf(YOU) < text.indexOf('Facts:'), 'the rules for facts come after it');
  });
  assert.ok(pages.length > 0);
  assert.deepEqual(await toldForPages(), pages);
  assert.equal((await decide(id, 'turn_on')).status, 409, 'only once');
});

test('the Style Review for pages and the rules for blogs leave each other alone, also when the Admin goes back', async () => {
  await blogWith(EDITS);
  const id = await turnOn();
  const { versions } = (await t.api(senior, 'GET', '/api/style-versions')).body;
  const pages = JSON.parse(versions.find(v => v.status === 'active').style_json);
  assert.equal(pages.blogs, undefined);
  assert.ok(pages.voice);
  assert.equal((await t.api(senior, 'POST', '/api/style-versions', { styleJson: { ...pages, voice: 'Calm', blogs: { rules: ['Mine'] } } })).status, 200);
  assert.deepEqual(await getActiveStyle().then(s => [s.style_json.voice, s.blogRules]), ['Calm', [YOU]]);
  assert.equal((await style()).inUse.number, 3);

  const back = await decide(id, 'take_back');
  assert.equal(back.status, 200, JSON.stringify(back.body));
  const { inUse, lastTurnedOn, examples, counts } = back.body.style;
  assert.deepEqual([inUse.number, inUse.rules, lastTurnedOn], [4, [], null]);
  assert.deepEqual([afters(examples), counts.factFixes], [afters(EDITS.slice(0, 3)), 1], 'to learn from once more');
  assert.deepEqual(await getActiveStyle().then(s => [s.style_json.voice, s.blogRules]), ['Calm', []]);
  assert.equal((await decide(id, 'take_back')).status, 409);
  assert.equal((await t.query("SELECT count(*)::int AS n FROM editorial_style_versions WHERE status = 'active'")).rows[0].n, 1);
});

test('the next version builds on the one before, and going back undoes only the newest', async () => {
  await blogWith(EDITS);
  await turnOn();
  await blogWith([edit('In conclusion, it depends.', 'Pick NMIMS if you can pay at once.')]);
  claude.rules = () => [{ number: 1, rule: YOU, examples: [] }, { number: 0, rule: PICK, examples: [1] }];
  const second = await find();
  assert.deepEqual(JSON.parse(tagIn(claude.requests.at(-1).messages[0].content, 'rules_now')), [{ number: 1, rule: YOU }]);
  assert.deepEqual(second.rules.map(r => [r.state, r.rule]), [['same', YOU], ['new', PICK]]);
  const [{ id: first }] = (await t.query("SELECT id FROM blog_style_proposals WHERE status = 'turned_on'")).rows;
  assert.equal((await decide(first, 'take_back')).status, 409, 'not while a proposal waits');
  assert.deepEqual((await decide(second.id, 'turn_on')).body.style.inUse.rules, [YOU, PICK]);
  assert.equal((await decide(first, 'take_back')).status, 409, 'the newest one first');
  assert.deepEqual((await decide(second.id, 'take_back')).body.style.inUse.rules, [YOU]);
  assert.deepEqual((await decide(first, 'take_back')).body.style.inUse.rules, []);
});

test('keeping the old version changes nothing, and the examples stay', async () => {
  await blogWith(EDITS);
  const { id } = await find();
  const { inUse, proposal, examples } = (await decide(id, 'keep')).body.style;
  assert.deepEqual([inUse.number, inUse.rules, proposal, afters(examples)], [1, [], null, afters(EDITS.slice(0, 3))]);
  assert.equal((await decide(id, 'turn_on')).status, 409);
});

test('a blog that\'s sent again doesn\'t teach the same twice', async () => {
  const id = await blogWith(EDITS);
  const { rules: [{ examples }] } = await find();
  await replaceStyleEdits(id, EDITS, senior.id);
  assert.deepEqual((await style()).examples.slice(0, 2).map(e => e.id), examples, 'the proposal still knows its examples');
  assert.equal((await decide((await style()).proposal.id, 'turn_on')).status, 200);

  const again = edit(EDITS[1].before, 'You pay in four parts.');
  await replaceStyleEdits(id, [EDITS[0], again, ...EDITS.slice(2)], senior.id);
  const now = await style();
  assert.deepEqual([afters(now.examples), now.counts], [[again.after], { examples: 1, leftOut: 0, blogs: 1, factFixes: 0 }]);
});

test('when Claude can\'t answer, the tab says so, and what was found before stays', async () => {
  await blogWith(EDITS);
  claude.rules = () => claudeError(529, 'Overloaded');
  const failed = await find();
  assert.match(failed.problem, /^Claude is busy/);
  assert.equal(failed.rules, null);
  assert.equal((await decide(failed.id, 'turn_on')).status, 409);

  claude.rules = () => [{ number: 0, rule: YOU, examples: [1] }];
  assert.equal((await find()).problem, null);
  claude.rules = () => claudeError(400, 'credit balance is too low');
  const kept = await find();
  assert.deepEqual([kept.problem, kept.rules.map(r => r.rule)], ['The Claude account has run out of credit.', [YOU]]);

  let answer;
  claude.rules = () => new Promise(resolve => { answer = resolve; });
  claude.requests = [];
  assert.equal((await ask()).body.proposal.running, true);
  assert.equal((await ask()).body.proposal.running, true);
  assert.equal((await decide(kept.id, 'turn_on')).status, 409, 'not while Claude is looking');
  answer([{ number: 0, rule: PICK, examples: [3] }]);
  assert.deepEqual((await whenFound()).rules.map(r => r.rule), [PICK]);
  assert.equal(claude.requests.length, 1);

  await t.query("UPDATE blog_style_proposals SET busy_until = '2020-01-01T00:00:00Z'");
  assert.match((await whenFound()).problem, /stopped halfway/);
  assert.equal((await decide(kept.id, 'turn_on')).status, 200);
});
