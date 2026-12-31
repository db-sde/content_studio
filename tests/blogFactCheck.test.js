// The fact check of a blog (server/ai/blogFactCheck.js): every wrong figure has to come out, also when Claude calls it
// right or leaves it out, and the person sees which page says what. Claude is a stand-in; how the page finds a claim in
// the text is in blogEditor.test.js.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { startTestApp } from './helpers/testApp.js';
import { startGemini } from './helpers/geminiStub.js';
import { addKbPage, nmimsMba } from './helpers/kbPages.js';
import { config } from '../server/config.js';
import { linesOf, readAnswer } from '../server/ai/blogFactCheck.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';
import { listFactsToCompare } from '../server/repositories/kbFactsRepo.js';
import { needsLook } from '../src/config/blogs.js';

// ---------------------------------------------------------------- what Claude is given, and what its answer comes to
const NO_TEXT = { title: '', body: '', faq: [], seo_title: '', meta_description: '', summary: '' };

test('a blog becomes lines: a table\'s row is one, and nothing is left out', () => {
  const lines = linesOf({
    title: 'Fees', faq: [{ question: 'How long?', answer: '2 years.' }], seo_title: 'SEO', meta_description: 'Meta', summary: 'Short',
    body: '<h2>Fees &amp; plans</h2><p>It costs<br><strong>INR 500</strong>, see <a href="https://example.test">their page</a>.</p><ul><li><p>One</p><ul><li><p>Two</p></li></ul></li></ul>'
      + '<table><tbody><tr><th colspan="1"><p>Plan</p></th><th><p>Fee</p></th></tr><tr><td><p>Full</p><p>paid once</p></td><td><p>&lt; INR 900</p></td></tr></tbody></table><p></p>'
  });
  assert.deepEqual(lines.map(l => [l.part, l.text]), [
    ['title', 'Fees'], ['body', 'Fees & plans'], ['body', 'It costs INR 500, see their page.'], ['body', 'One'], ['body', 'Two'],
    ['body', 'Plan | Fee'], ['body', 'Full paid once | < INR 900'], ['faq', 'How long?'], ['faq', '2 years.'], ['seo_title', 'SEO'], ['meta_description', 'Meta'], ['summary', 'Short']
  ]);
  assert.deepEqual(lines[2].links, [{ words: 'their page', href: 'https://example.test' }]);
});

const FACT = { university: 'NMIMS', mode: 'online', program: 'MBA', specialization: null, type: 'fee', value: 'INR 1,79,000', normalized: '179000', unit: 'total', year: null, status: 'matches', thing: 'fee', pages: [{ title: 'NMIMS Online MBA', type: 'course' }] };
const read = (text, claims, facts = [FACT]) => readAnswer(
  { claims: claims.map(([words, figure, verdict, ids = [], line = 1]) => ({ line, words, figure, facts: ids, reason: 'Because.', verdict })) },
  { lines: linesOf({ ...NO_TEXT, body: `<p>${text}</p>` }), facts }
);
const statuses = (result) => result.claims.map(c => [c.figure, c.status]);

test('"matches" only counts with a fact that has the figure', () => {
  const text = 'It costs INR 1,97,000.';
  const claim = (...rest) => [['costs INR 1,97,000', 'INR 1,97,000', ...rest]];
  for (const [verdict, ids, status] of [
    ['matches', [1], 'differs'], ['differs', [1], 'differs'], ['matches', [], 'no_source'], ['matches', [7], 'no_source'], ['no_source', [], 'no_source'], ['no_claim', [], 'no_source']
  ]) assert.deepEqual(statuses(read(text, claim(verdict, ids))), [['INR 1,97,000', status]], `${verdict} ${ids}`);
  assert.deepEqual(statuses(read('It costs Rs 1.79 lakh.', [['costs Rs 1.79 lakh', 'Rs 1.79 lakh', 'matches', [1]]])), [['Rs 1.79 lakh', 'matches']], 'however it\'s written');
});

test('a figure that Claude left out is shown as not compared', () => {
  const text = 'It costs INR 1,79,000 in all, or INR 9,000 a month, and INR 9,000 for exams.';
  const right = ['costs INR 1,79,000', 'INR 1,79,000', 'matches', [1]];
  assert.deepEqual(statuses(read(text, [right])), [['INR 1,79,000', 'matches'], ['9,000', 'skipped'], ['9,000', 'skipped']]);
  assert.deepEqual(statuses(read(text, [right, ['INR 9,000 a month', 'INR 9,000', 'no_source']])).map(([, status]) => status).sort(), ['matches', 'no_source', 'skipped'], 'there twice, claimed once');
  assert.deepEqual(statuses(read(text, [['costs 1,79,000 rupees', '1,79,000 rupees', 'matches', [1]]]))[0], ['1,79,000', 'skipped'], 'words that aren\'t there');
  assert.deepEqual(statuses(read(text, [[...right, 2]]))[0], ['1,79,000', 'skipped'], 'another line');
  const [skipped] = read('A two-year degree with 2 intakes and NAAC A++.', [['two-year degree', 'two-year', 'no_source']]).claims.filter(c => c.status === 'skipped');
  assert.equal(skipped.figure, '2', 'a number in words doesn\'t stand for another one in digits');
  assert.match(skipped.words, /2 intakes/);
});

test('a number that states nothing isn\'t a claim, but money, a duration or a grade always is', () => {
  const none = read('Check 3 things.', [['Check 3 things', '3', 'no_claim']]);
  assert.deepEqual([none.claims, none.numbers], [[], ['3']]);
  for (const [text, figure] of [['It takes three years.', 'three'], ['It takes 3-4 years.', '3-4'], ['Pay ₹500 first.', '500'], ['About 45% pass.', '45'], ['It has an A+ grade.', 'A+'], ['Over 12000 students.', '12000']]) {
    assert.deepEqual(statuses(read(text, [[figure, figure, 'no_claim']])), [[figure, 'no_source']], text);
  }
});

test('what our own pages disagree on is never right, and the rest of it is listed', () => {
  const side = (value, normalized, title) => ({ ...FACT, type: 'fee', unit: 'per semester', value, normalized, status: 'conflict', thing: 'semester', pages: [{ title, type: 'course' }] });
  const grade = (value) => ({ ...FACT, type: 'naac', unit: '', value, normalized: value, thing: 'naac' });
  const facts = [FACT, side('INR 50,000', '50000', 'A'), side('INR 55,000', '55000', 'B'), grade('A+'), grade('A++')];
  const used = read('It costs INR 50,000 per semester.', [['costs INR 50,000', 'INR 50,000', 'matches', [2]]], facts);
  assert.deepEqual(statuses(used), [['INR 50,000', 'conflict']]);
  assert.deepEqual(used.claims[0].sources.map(s => [s.value, s.pages[0].title]), [['INR 50,000', 'A'], ['INR 55,000', 'B']]);
  assert.deepEqual(used.disagreed.map(sources => sources.map(s => s.value)), [['A+', 'A++']], 'two NAAC grades can\'t both be right');
  assert.equal(read('No figures.', [], facts).disagreed.length, 2);
});

test('a claim without a figure may come from the text of our pages, a figure only from our facts', () => {
  const passage = (page, driveFileId) => ({ page, heading: 'Paying', text: 'There is a no-cost EMI from INR 9,000.', type: 'blog', wpUrl: null, driveFileId });
  const passages = [passage('Fees guide', 'g1'), passage('Fees guide', 'g1'), passage('EMI guide', 'g2')];
  const judged = (text, figure, pages, verdict = 'on_page') => readAnswer(
    { claims: [{ line: 1, words: figure, figure, facts: [], pages, reason: '', verdict }] }, { lines: linesOf({ ...NO_TEXT, body: `<p>${text}</p>` }), facts: [FACT], passages }
  ).claims[0];
  const found = judged('It has a no-cost EMI.', 'a no-cost EMI', [1, 2, 3]);
  assert.deepEqual([found.status, needsLook(found)], ['on_page', false]);
  assert.deepEqual(found.sources[0].pages.map(p => [p.title, p.type, p.url]), [
    ['Fees guide', 'blog', 'https://docs.google.com/document/d/g1/edit'], ['EMI guide', 'blog', 'https://docs.google.com/document/d/g2/edit']
  ], 'each page once');
  assert.equal(judged('It has a no-cost EMI.', 'a no-cost EMI', [9]).status, 'no_source', 'a passage that isn\'t there');
  assert.equal(judged('You need maths at 10+2 level.', 'maths at 10+2 level', [1]).status, 'on_page', 'a school level is no figure');
  assert.deepEqual(statuses(read('Maths at 10+2, a 10+2+3 degree and 12 papers.', [])), [['12', 'skipped']]);
  for (const figure of ['INR 9,000', 'three years', 'NAAC A+', '10+2 with 50%']) {
    const claim = judged(`It says ${figure}.`, figure, [1]);
    assert.deepEqual([claim.status, needsLook(claim)], ['no_source', true], figure);
    assert.match(claim.reason, /isn't among our facts/);
  }
});

// ---------------------------------------------------------------- on the server
const BODY = '<h2>NMIMS online MBA fees</h2><p>The total fee is INR 1,79,000 for 2 years.</p><p>Paid monthly it comes to INR 12,345, and the degree takes 3 years.</p>'
  + '<table><tbody><tr><th><p>Plan</p></th><th><p>Fee</p></th></tr><tr><td><p>One-time</p></td><td><p>INR 1,97,000</p></td></tr><tr><td><p>Semester</p></td><td><p>INR 50,000</p></td></tr></tbody></table>'
  + '<ul><li><p>NAAC A++ rated</p></li></ul><p>Placements grew by <a href="https://example.test/report">45%</a> last year.</p>';
const FAQ = [{ question: 'What does an exam cost?', answer: 'Each exam costs INR 500.' }];

// Claude: each claim is made from the request itself, so that its line and the ids of its facts are right.
const claude = {};
const tagIn = (text, name) => new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(text)[1];
const say = (words, figure, verdict, values = [], reason = '') => ({ facts, lines }) => ({
  line: lines.findIndex(l => l.includes(words)) + 1, words, figure, verdict, reason, facts: values.map(value => facts.find(f => f.value === value).id)
});
const HONEST = [
  say('total fee is INR 1,79,000', 'INR 1,79,000', 'matches', ['INR 1,79,000']), say('for 2 years', '2 years', 'matches', ['2 years']),
  say('comes to INR 12,345', 'INR 12,345', 'differs', ['INR 1,79,000'], 'The total over 24 months is less.'), say('takes 3 years', '3 years', 'differs', ['2 years'], 'It takes 2 years.'),
  say('INR 1,97,000', 'INR 1,97,000', 'differs', ['INR 1,79,000'], 'The one-time fee is INR 1,79,000.'), say('INR 50,000', 'INR 50,000', 'matches', ['INR 50,000']),
  say('NAAC A++ rated', 'A++', 'matches', ['A++']), say('grew by 45%', '45%', 'no_source'), say('costs INR 500', 'INR 500', 'no_source')
];
async function answerTo(body, options) {
  const prompt = body.messages[0].content;
  const asked = typeof prompt === 'string' ? prompt : prompt.at(-1).text;
  const [facts, pages, lines] = [JSON.parse(tagIn(asked, 'facts')), JSON.parse(tagIn(asked, 'pages')), tagIn(asked, 'blog').split('\n')];
  claude.requests.push({ body, options, facts, pages, lines });
  await claude.waitFor;
  if (claude.error) throw claude.error;
  return {
    content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify({ claims: claude.claims.map(claim => claim({ facts, pages, lines })) }) }],
    stop_reason: 'end_turn', usage: { input_tokens: 9000, output_tokens: 3000 }
  };
}

let t, senior, second, intern;
before(async () => {
  t = await startTestApp();
  [senior, second, intern] = [await t.createUser('Senior Facts', 'senior'), await t.createUser('Second Senior', 'senior'), await t.createUser('Intern Facts', 'intern')];
  setAnthropicClient({ messages: { stream: (body, options) => ({ finalMessage: () => answerTo(body, options) }) } });
  const mba = await nmimsMba(t);
  const total = ['fee', 'INR 1,79,000', 'total', '179000'];
  await addKbPage(t, mba, { title: 'NMIMS Online MBA', text: 'Fees.', facts: [total, ['fee', 'INR 50,000', 'per semester', '50000'], ['duration', '2 years', '', '24'], ['naac', 'A+', '', 'A+'], ['naac', 'A++', '', 'A++'], ['nirf', '24', 'management', '24', false]] });
  await addKbPage(t, mba, { title: 'NMIMS Online MBA Finance', text: 'More fees.', facts: [total, ['fee', 'INR 55,000', 'per semester', '55000']] });
});
after(async () => { setAnthropicClient(null); await t.close(); });
beforeEach(() => { Object.assign(claude, { requests: [], claims: HONEST, error: null, waitFor: null }); });

const get = async (id) => (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
const onBoard = async (id) => (await t.api(senior, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id);
const save = async (id, changes) => {
  const r = await t.api(senior, 'PUT', `/api/blogs/${id}`, { version: (await get(id)).version, changes });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
async function blogInReview(changes = { title: 'What the NMIMS Online MBA costs', body: BODY, faq: FAQ }) {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic: 'NMIMS Online MBA fees', keyword: 'nmims online mba fees' })).body.blog;
  await save(id, { angle: 'Fees first' });
  for (const action of ['approve_topic', 'start_writing']) {
    const r = await t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action, version: (await get(id)).version });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  await save(id, changes);
  return id;
}
const start = async (id, user = senior) => t.api(user, 'POST', `/api/blogs/${id}/fact-check`, { version: (await get(id)).version });
async function whenDone(id) {
  for (let i = 0; i < 200; i++) {
    const { check } = (await t.api(senior, 'GET', `/api/blogs/${id}/fact-check`)).body;
    if (!check.running) return check;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('The check never ended.');
}

test('"Check again" gives every figure a status and the page it comes from', async () => {
  const id = await blogInReview();
  assert.equal((await get(id)).factCheck, null);
  assert.equal((await onBoard(id)).facts_checked, false);
  assert.equal((await start(id)).status, 202);
  const check = await whenDone(id);
  assert.equal(check.problem, null);
  assert.deepEqual(statuses(check.result), [
    ['INR 1,79,000', 'matches'], ['2 years', 'matches'], ['INR 12,345', 'differs'], ['3 years', 'differs'], ['INR 1,97,000', 'differs'], ['INR 50,000', 'conflict'], ['A++', 'conflict'],
    ['45%', 'linked'], ['INR 500', 'no_source']
  ]);
  const [total, , monthly, , oneTime, semester, naac] = check.result.claims;
  assert.deepEqual(total.sources[0].pages.map(p => p.title).sort(), ['NMIMS Online MBA', 'NMIMS Online MBA Finance']);
  assert.match(total.sources[0].pages[0].url, /^https:\/\/docs\.google\.com\//);
  assert.deepEqual([monthly.reason, monthly.sources[0].value], ['The total over 24 months is less.', 'INR 1,79,000']);
  assert.equal(oneTime.line, 'One-time | INR 1,97,000');
  assert.deepEqual(semester.sources.map(s => [s.value, s.pages[0].title]), [['INR 50,000', 'NMIMS Online MBA'], ['INR 55,000', 'NMIMS Online MBA Finance']]);
  assert.deepEqual(naac.sources.map(s => s.value), ['A+', 'A++']);
  assert.deepEqual([check.result.disagreed, check.result.numbers], [[], []]);

  const [{ body, options, facts, lines }] = claude.requests;
  assert.equal(claude.requests.length, 1);
  assert.deepEqual([body.model, body.output_config.effort], ['claude-opus-5-6', 'medium']);
  assert.ok(options.signal instanceof AbortSignal && options.timeout > 0, 'it can\'t hang forever');
  assert.ok(!facts.some(f => f.type === 'nirf'), 'one without a source is no proof');
  assert.deepEqual(facts.map(f => f.id), facts.map((_, i) => i + 1));
  assert.ok(lines.includes('10. [FAQ] What does an exam cost?'), lines.join('\n'));

  const now = await get(id);
  assert.equal(now.body, BODY, 'the blog itself is never changed');
  assert.deepEqual([now.factCheck.textKey === now.text_key, now.costInr > 0], [true, true]);
  const row = await onBoard(id);
  assert.deepEqual([row.facts_checked, row.facts_to_look_at, row.text_changed], [true, 6, false]);
});

test('"Check again" also looks up what our pages say in words', async () => {
  const gemini = await startGemini();
  config.gemini.apiKey = 'test-gemini-key';
  try {
    await addKbPage(t, await nmimsMba(t), { title: 'Paying for the NMIMS MBA', text: 'Students can pay with a no-cost EMI of a partner bank.', type: 'blog' });
    const id = await blogInReview({ title: 'Paying for NMIMS', body: '<h2>Paying with an EMI</h2><p>You can pay with a no-cost EMI.</p>' });
    claude.claims = [({ lines, pages }) => ({
      line: lines.findIndex(l => l.includes('You can pay')) + 1, words: 'a no-cost EMI', figure: 'a no-cost EMI', facts: [], reason: '', verdict: 'on_page',
      pages: pages.filter(p => p.text.includes('no-cost EMI')).map(p => p.id)
    })];
    await start(id);
    const { result } = await whenDone(id);
    assert.deepEqual(statuses(result), [['a no-cost EMI', 'on_page']]);
    assert.deepEqual(result.claims[0].sources[0].pages.map(p => p.title), ['Paying for the NMIMS MBA']);
    assert.deepEqual(Object.keys(claude.requests[0].pages[0]), ['id', 'page', 'heading', 'text']);
    assert.ok(gemini.requests.flat().some(r => r.content.parts[0].text.includes('Paying with an EMI')), 'by its headings');
    assert.equal((await onBoard(id)).facts_to_look_at, 0);
  } finally {
    config.gemini.apiKey = '';
    await gemini.close();
  }
});

test('every wrong figure comes out, also when Claude calls it right or leaves it out', async () => {
  const id = await blogInReview();
  const right = HONEST.filter((_, i) => [0, 1, 5, 6, 7].includes(i));
  claude.claims = [
    ...right, say('comes to INR 12,345', 'INR 12,345', 'matches', ['INR 1,79,000']), say('INR 1,97,000', 'INR 1,97,000', 'no_claim'),
    ({ lines }) => ({ line: lines.length, words: 'costs Rs. 500', figure: 'Rs. 500', facts: [1], reason: '', verdict: 'matches' })
  ];
  await start(id);
  const { result } = await whenDone(id);
  const toLookAt = result.claims.filter(needsLook).map(c => c.figure);
  for (const wrong of ['INR 12,345', '3', 'INR 1,97,000', '500']) assert.ok(toLookAt.includes(wrong), `${wrong}: ${JSON.stringify(statuses(result))}`);
  assert.deepEqual(result.claims.filter(c => c.status === 'matches').map(c => c.figure), ['INR 1,79,000', '2 years']);
});

test('a text that was changed after the check is known to be', async () => {
  const id = await blogInReview();
  await start(id);
  const { textKey } = await whenDone(id);
  const { faq } = await get(id);
  assert.notEqual((await save(id, { faq: [{ ...faq[0], answer: 'Each exam costs INR 600.' }] })).text_key, textKey);
  assert.equal((await onBoard(id)).text_changed, true);
  assert.equal((await save(id, { faq })).text_key, textKey, 'put back as it was');
  await save(id, { angle: 'Something else' });
  assert.equal((await onBoard(id)).text_changed, false, 'the angle isn\'t part of the text');
});

test('only one check of a blog runs at a time, and one that failed keeps what was known', async () => {
  const id = await blogInReview();
  let letGo;
  claude.waitFor = new Promise(resolve => { letGo = resolve; });
  assert.equal((await start(id, second)).body.check.running, true);
  assert.equal((await start(id, second)).body.check.running, true);
  letGo();
  const first = await whenDone(id);
  assert.equal(claude.requests.length, 1);
  assert.equal(first.result.claims.length, 9);

  claude.error = Anthropic.APIError.generate(400, { type: 'error', error: { type: 'x', message: 'Your credit balance is too low.' } }, 'x', new Headers());
  await start(id, second);
  const failed = await whenDone(id);
  assert.match(failed.problem, /run out of credit/);
  assert.deepEqual([failed.result, failed.checkedAt], [first.result, first.checkedAt]);

  // The server went to sleep in the middle of it.
  await t.query("UPDATE blog_checks SET busy_until = '2020-01-01T00:00:00Z', problem = NULL WHERE blog_id = $1", [id]);
  assert.match((await whenDone(id)).problem, /stopped halfway/);
  claude.error = null;
  assert.equal((await start(id, second)).body.check.running, true);
  assert.equal((await whenDone(id)).problem, null);
});

test('who may have a blog checked, and when', async () => {
  const id = await blogInReview();
  const { version } = await get(id);
  const ask = (user, body = { version }, blog = id) => t.api(user, 'POST', `/api/blogs/${blog}/fact-check`, body);
  assert.equal((await ask(intern)).status, 403);
  assert.equal((await t.api(intern, 'GET', `/api/blogs/${id}/fact-check`)).status, 403);
  const late = await ask(senior, { version: version - 1 });
  assert.deepEqual([late.status, late.body.code], [409, 'changed_elsewhere']);
  const empty = await blogInReview({ title: 'Nothing yet' });
  assert.match((await ask(senior, { version: (await get(empty)).version }, empty)).body.error, /no text/);
  const topic = (await t.api(senior, 'POST', '/api/blogs', { topic: 'NMIMS exams', keyword: 'nmims exams' })).body.blog;
  assert.equal((await ask(senior, { version: topic.version }, topic.id)).status, 409);
  assert.equal(claude.requests.length, 0);
});

test('when there are too many facts, the ones about the blog\'s own program come first', async () => {
  const mba = await nmimsMba(t);
  const { rows: [bba] } = await t.query("SELECT id, university_id FROM programs WHERE university_id = $1 AND program = 'BBA' AND mode = 'online' AND specialization IS NULL", [mba.university_id]);
  await addKbPage(t, bba, { title: 'NMIMS Online BBA', text: 'Other fees.', facts: [['fee', 'INR 1,20,000', 'total', '120000'], ['duration', '3 years', '', '36']] });
  await addKbPage(t, { university_id: mba.university_id, id: null }, { title: 'NMIMS Online', text: 'About.', type: 'university', facts: [['nirf', '21', 'management', '21']] });
  const programsOf = async (limit) => (await listFactsToCompare({
    universityIds: [mba.university_id], programIds: [mba.id, bba.id], everywhereIds: [mba.id], types: ['fee'], limit
  })).map(f => f.program);
  const all = await programsOf(400);
  const own = all.filter(program => program === 'MBA').length;
  assert.deepEqual(all, [...Array(own).fill('MBA'), null, 'BBA', 'BBA'], 'then the university itself, then its other programs');
  assert.deepEqual(await programsOf(own), Array(own).fill('MBA'));
});
