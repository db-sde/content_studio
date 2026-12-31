// Learning how DegreeBaba writes, first part (server/blogStyle): what a person changed in the wording of a draft that Content
// Studio wrote becomes an example, before and after. A corrected fact doesn't, and neither does what Claude wrote itself.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { editsIn } from '../server/blogStyle/compare.js';

// ---------------------------------------------------------------- comparing two texts

const fact = (words) => `<span data-locked="fact">${words}</span>`;
const keyword = (words) => `<span data-locked="keyword">${words}</span>`;
const OPENING = `Pursuing an ${keyword('online MBA')} enables working professionals to enhance their career prospects significantly.`;
const PACE = 'A distance MBA suits you if you study well alone and can keep your own pace.';
const FEE = `The total fee at NMIMS is ${fact('INR 1,96,000')}.`;
const draft = {
  body: `<p>${OPENING} It takes two years.</p>
<h2>What it costs</h2>
<p>${FEE} You can pay it in four parts.</p>
<table><tbody><tr><th>Plan</th><td>One payment</td></tr></tbody></table>
<p>In conclusion, both programs offer unique benefits.</p>
<ul><li>Live classes are held on weekends.</li></ul>
<h2>Who can apply</h2>
<p>You need a degree with 50% marks. You don't need an entrance exam.</p>
<p>${PACE}</p>`,
  faq: [{ question: 'How long does it take?', answer: 'Both modes commonly run for 2 years.' }]
};
const plain = (html) => html.replace(/<[^>]+>/g, '');
// What's found when a person changes the draft's body like this: [[old, new], ...].
function edits(...changes) {
  let { body } = draft;
  for (const [from, to] of changes) {
    assert.ok(body.includes(from), from);
    body = body.replace(from, to);
  }
  return editsIn({ draft, blog: { ...draft, body } });
}
const example = (from, to) => ({ part: 'body', before: plain(from), after: plain(to), onlyFacts: false });

test('a sentence in other words is an example, before and after', () => {
  const opening = `If you work full time, an ${keyword('online MBA')} lets you study without leaving your job.`;
  const end = 'Pick the distance MBA if your company pays. Otherwise, the online one costs less.';
  assert.deepEqual(edits([OPENING, opening]), [example(OPENING, opening)]);
  assert.deepEqual(edits(['What it costs', 'How much you pay']), [example('What it costs', 'How much you pay')], 'a heading, too');
  assert.deepEqual(
    edits([OPENING, opening], ['In conclusion, both programs offer unique benefits.', end]),
    [example(OPENING, opening), example('In conclusion, both programs offer unique benefits.', end)], 'also when hardly a word is the same'
  );
  const two = 'A distance MBA suits you if you study well alone. You also have to keep your own pace.';
  assert.deepEqual(edits([PACE, two]), [example(PACE, two)], 'one sentence made into two');
  const [question, answer] = ['How long does it take?', 'You finish either one in 2 years.'];
  assert.deepEqual(
    editsIn({ draft, blog: { ...draft, faq: [{ question, answer }] } }),
    [{ part: 'faq', before: 'Both modes commonly run for 2 years.', after: answer, onlyFacts: false }]
  );
});

test('a corrected figure, fact or keyword isn\'t style', () => {
  const corrected = (...change) => edits(change).map(edit => edit.onlyFacts);
  assert.deepEqual(corrected('INR 1,96,000', 'INR 2,10,000'), [true]);
  assert.deepEqual(corrected('50% marks', '45% marks'), [true], 'also a figure that isn\'t protected');
  assert.deepEqual(corrected(FEE, `The fee per year at NMIMS is ${fact('INR 98,000')}.`), [true], 'with the few words that belong to it');
  assert.deepEqual(corrected(keyword('online MBA'), 'online degree'), [true]);
  assert.deepEqual(corrected('It takes two years.', 'It takes 24 months.'), [false], 'the same figure in other words is style');
  assert.deepEqual(corrected(FEE, `If you join NMIMS today, you pay ${fact('INR 98,000')} every year until you finish.`), [false], 'and so is a new sentence around another figure');
});

test('what was only added, removed, moved, linked or protected is no example', () => {
  const CLASSES = '<ul><li>Live classes are held on weekends.</li></ul>';
  for (const [what, ...changes] of [
    ['nothing'],
    ['a new sentence', ['in four parts.', 'in four parts. Ask about the plans first.']],
    ['a removed sentence', [' You can pay it in four parts.', '']],
    ['a new paragraph', ['<p>In conclusion', '<p>Loans are possible as well.</p><p>In conclusion']],
    ['a new section', ['<h2>Who can apply</h2>', '<h2>Our advice</h2><p>Talk to somebody who finished last summer.</p><h2>Who can apply</h2>']],
    ['a paragraph somewhere else', [CLASSES, ''], [`<p>${PACE}</p>`, `<p>${PACE}</p>${CLASSES}`]],
    ['a sentence somewhere else', [' It takes two years.', ''], [PACE, `${PACE} It takes two years.`]],
    ['a link', ['Live classes', '<a href="https://degreebaba.com/">Live classes</a>']],
    ['a protected part', ['four parts', fact('four parts')]],
    ['the editor\'s own HTML', ['<li>Live classes are held on weekends.</li>', '<li><p>Live classes are held&nbsp;on <strong>weekends</strong>.</p></li>']],
    ['the round quotation marks of Google Docs', ['don\'t', 'don’t']],
    ['a table', ['One payment', 'Everything at once, before the first class']]
  ]) assert.deepEqual(edits(...changes), [], what);
});

test('what Claude wrote when a person had it write a section again isn\'t the person\'s', () => {
  const again = `<p>One year at NMIMS costs ${fact('INR 98,000')}. Most universities let you pay in parts. Ask each one for its plan before you decide.</p>`;
  const found = (section) => editsIn({
    draft, rewrites: [again], blog: { ...draft, body: draft.body.replace(/(<h2>What it costs<\/h2>)[\s\S]*?(?=<h2>Who)/, `$1${section}`) }
  });
  assert.deepEqual(found(again), []);
  const [from, to] = ['Ask each one for its plan before you decide.', 'Ask each one for its plan first.'];
  assert.deepEqual(found(again.replace(from, to)), [example(from, to)], 'but what they change in that is');
});

// ---------------------------------------------------------------- when a blog goes to the Admin

let t, intern, senior, admin;
before(async () => {
  t = await startTestApp();
  intern = await t.createUser('Intern Style', 'intern');
  senior = await t.createUser('Senior Style', 'senior');
  admin = await t.createUser('Admin Style', 'admin');
});
after(async () => { await t.close(); });
beforeEach(async () => { await t.query('DELETE FROM blogs'); });

const read = async (id) => (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
const save = async (id, changes) => assert.equal((await t.api(senior, 'PUT', `/api/blogs/${id}`, { version: (await read(id)).version, changes })).status, 200);
const act = async (id, action, user = senior, message = '') => t.api(user, 'POST', `/api/blogs/${id}/actions`, { action, version: (await read(id)).version, message });
const send = async (id) => assert.equal((await act(id, 'send_to_admin')).body.blog.stage, 'admin_review');
const style = async () => (await t.api(admin, 'GET', '/api/blogs/style')).body.style;
const wording = (examples) => examples.map(e => [e.before, e.after, e.leftOut]);

const INTRODUCTION = 'Pursuing an online MBA enables professionals to grow.';
const WRITTEN = {
  outline: { title: 'Online MBA', introduction: [], sections: [{ heading: 'Fees', points: [], words: 100 }] },
  'part 0': { html: `<p>${INTRODUCTION}</p>`, figuresToCheck: [] },
  'part 1': { html: `<p>The fee is ${fact('INR 1,96,000')}. You pay it in four parts.</p>`, figuresToCheck: [] },
  rest: { faq: [], seo_title: 'Online MBA', meta_description: 'What it costs.', slug: 'online-mba', summary: '' }
};
const bodyWith = ({ introduction = INTRODUCTION, fee = 'INR 1,96,000', payment = 'You pay it in four parts.' }) => (
  `<p>${introduction}</p><h2>Fees</h2><p>The fee is ${fact(fee)}. ${payment}</p>`
);

let no = 0;
// A blog that's with the Senior. `steps`: what Content Studio did for its draft, null when a person wrote it.
async function blogOf(body, steps = WRITTEN) {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic: 'Online MBA fees', keyword: 'online mba' })).body.blog;
  await save(id, { angle: 'Every rupee' });
  await act(id, 'approve_topic');
  await act(id, 'start_writing');
  if (steps) await t.query('INSERT INTO blog_drafting (blog_id) VALUES ($1)', [id]);
  for (const [step, result] of Object.entries(steps || {})) {
    await t.query('INSERT INTO blog_drafting_steps (blog_id, round, step, result) VALUES ($1, 1, $2, $3::jsonb)', [id, step, JSON.stringify(result)]);
  }
  await save(id, { title: 'What an online MBA costs', body, seo_title: 'Online MBA', meta_description: 'What it costs.', slug: `style-${++no}` });
  return id;
}

test('an edited sentence shows up in Style learning, and a changed fee is only counted', async () => {
  const introduction = 'An online MBA lets you study while you work.';
  const id = await blogOf(bodyWith({ introduction, fee: 'INR 2,10,000' }));
  assert.deepEqual((await style()).examples, [], 'not before the Senior is done with it');
  await send(id);

  const { examples, counts, inUse, autoDrafts } = await style();
  assert.deepEqual(wording(examples), [[INTRODUCTION, introduction, false]]);
  const [{ blogId, title, part, by }] = examples;
  assert.deepEqual({ blogId, title, part, by }, { blogId: id, title: 'What an online MBA costs', part: 'body', by: 'Senior Style' });
  assert.deepEqual(counts, { examples: 1, leftOut: 0, blogs: 1, factFixes: 1 });
  const { rows: [active] } = await t.query("SELECT activated_at FROM editorial_style_versions WHERE status = 'active'");
  assert.deepEqual([inUse, autoDrafts], [{ number: 1, since: active.activated_at, rules: [] }, true]);
});

test('only the Admin sees the examples, and may leave one out', async () => {
  await send(await blogOf(bodyWith({ introduction: 'An online MBA lets you study while you work.' })));
  const [{ id }] = (await style()).examples;
  const change = (user, body, which = id) => t.api(user, 'PUT', `/api/blogs/style/examples/${which}`, body);
  for (const user of [intern, senior]) {
    assert.equal((await t.api(user, 'GET', '/api/blogs/style')).status, 403);
    assert.equal((await change(user, { leftOut: true })).status, 403);
  }
  const left = await change(admin, { leftOut: true });
  assert.deepEqual([left.status, left.body.style.examples[0].leftOut, left.body.style.counts], [200, true, { examples: 0, leftOut: 1, blogs: 0, factFixes: 0 }]);
  assert.equal((await change(admin, { leftOut: false })).body.style.counts.examples, 1);
  assert.equal((await change(admin, {})).status, 400);
  for (const which of [id + 1000, 'x']) assert.equal((await change(admin, { leftOut: true }, which)).status, 404);
});

test('a blog that\'s sent back and sent again counts once, and what was left out stays left out', async () => {
  const [introduction, payment] = ['An online MBA lets you study while you work.', 'Four payments are enough.'];
  const id = await blogOf(bodyWith({ introduction, fee: 'INR 2,10,000' }));
  await send(id);
  await t.api(admin, 'PUT', `/api/blogs/style/examples/${(await style()).examples[0].id}`, { leftOut: true });
  assert.equal((await act(id, 'send_back', admin, 'Shorter')).body.blog.stage, 'senior_review');
  await save(id, { body: bodyWith({ introduction, fee: 'INR 2,10,000', payment }) });
  await send(id);

  const { examples, counts } = await style();
  assert.deepEqual(wording(examples), [[INTRODUCTION, introduction, true], ['You pay it in four parts.', payment, false]]);
  assert.deepEqual(counts, { examples: 1, leftOut: 1, blogs: 1, factFixes: 1 });
});

test('a section that Claude wrote again is compared with that text, not with the first draft', async () => {
  const id = await blogOf(`<p>${INTRODUCTION}</p><h2>Fees</h2><p>One year costs ${fact('INR 98,000')}. Most people pay in parts. Ask for the plan first.</p>`);
  await t.query(`INSERT INTO generation_logs (draft_id, page_type, field_key, attempt_number, model, prompt, facts_json, style_version, output)
    VALUES ($1, 'automated_blog', 'section', 1, 'x', '', '{}', 'v1', $2)`,
  [`blog_${id}`, `\`\`\`html\n<p>One year costs ${fact('INR 98,000')}. Most people pay in parts. Ask for the plan before you decide.</p>\n\`\`\``]);
  await send(id);
  assert.deepEqual(wording((await style()).examples), [['Ask for the plan before you decide.', 'Ask for the plan first.', false]]);
});

test('a blog that a person wrote has nothing to learn from, and a problem never holds a blog up', async () => {
  await send(await blogOf(bodyWith({}), null));
  const { error } = console;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try {
    await send(await blogOf(bodyWith({ introduction: 'Quite another text.' }), { outline: {} }));
  } finally { console.error = error; }
  assert.match(logged.join('\n'), /style examples couldn't be collected/);
  assert.deepEqual((await style()).counts, { examples: 0, leftOut: 0, blogs: 0, factFixes: 0 });
});
