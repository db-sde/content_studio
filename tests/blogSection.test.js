// "Regenerate section" in the blog editor (server/ai/blogSection.js, src/blogs/sections.js): which section is meant, what
// Claude is given and told, what's done with its answer, and who may ask. Claude and Gemini are stand-ins.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { startTestApp } from './helpers/testApp.js';
import { startGemini, embeddingOf } from './helpers/geminiStub.js';
import { config } from '../server/config.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';
import { __setGeminiRetryDelaysForTests } from '../server/integrations/geminiEmbeddings.js';
import { factTypesFor, figuresToCheck, sectionHtmlFrom } from '../server/ai/blogSection.js';
import { programsEverywhere } from '../server/kb/tagging.js';
import { listFactsForWriting } from '../server/repositories/kbFactsRepo.js';
import { lostParts, replaceSection, sectionAt } from '../src/blogs/sections.js';

// ---------------------------------------------------------------- in the editor
const schema = new Schema({
  nodes: { doc: { content: 'block+' }, paragraph: { group: 'block', content: 'text*' }, heading: { group: 'block', content: 'text*', attrs: { level: {} } }, text: {} },
  marks: { locked: { attrs: { kind: {} } } }
});
const p = (...parts) => schema.node('paragraph', null, parts.map(part => (typeof part === 'string' ? schema.text(part) : schema.text(part.fact, [schema.mark('locked', { kind: 'fact' })]))));
const h = (level, text) => schema.node('heading', { level }, [schema.text(text)]);
const docOf = (...blocks) => schema.node('doc', null, blocks);

test('a section goes from its main heading to the next one', () => {
  const doc = docOf(p('Intro.'), h(2, 'Fees'), p('It costs money.'), h(3, 'EMI'), p('Yes.'), h(2, 'Exams'), p('Online.'));
  const at = (text) => {
    let pos;
    doc.descendants((node, offset) => { if (node.isText && node.text === text) pos = offset; });
    const { heading, from, to } = sectionAt(doc, pos);
    return [heading, doc.textBetween(from, to, '|')];
  };
  assert.deepEqual(at('Intro.'), ['', 'Intro.']);
  for (const place of ['Fees', 'It costs money.', 'EMI', 'Yes.']) assert.deepEqual(at(place), ['Fees', 'It costs money.|EMI|Yes.'], place);
  assert.deepEqual(at('Online.'), ['Exams', 'Online.']);
  assert.deepEqual(sectionAt(docOf(h(2, 'Only a heading')), 1), { heading: 'Only a heading', from: 16, to: 16 });
});

test('the new text takes the section\'s place, and the cursor stays in that section', () => {
  const doc = docOf(p('Intro.'), h(2, 'Fees'), p('Old.'), h(2, 'Exams'), p('Online.'));
  const section = sectionAt(doc, 12);
  const { doc: after, selection } = replaceSection(EditorState.create({ doc }).tr, section, docOf(p('New.'), p('More.')));
  assert.equal(after.textBetween(0, after.content.size, '|'), 'Intro.|Fees|New.|More.|Exams|Online.');
  assert.equal(sectionAt(after, selection.from).heading, 'Fees');
});

test('protected parts that the new text leaves out are named', () => {
  const doc = docOf(p({ fact: 'INR 5,000' }), h(2, 'Fees'), p('It costs ', { fact: 'INR 1,53,000' }, ' with ', { fact: 'NAAC A+' }), h(2, 'Exams'), p({ fact: 'Online' }));
  const section = sectionAt(doc, 20);
  assert.deepEqual(lostParts(doc, section, docOf(p('The fee is INR  1,53,000.'))), ['NAAC A+']);
  assert.deepEqual(lostParts(doc, section, docOf(p('INR 1,53,000 and NAAC A+'))), []);
});

// ---------------------------------------------------------------- Claude's answer
test('the answer is cleaned to what the editor can hold, without the section\'s own heading', () => {
  assert.equal(sectionHtmlFrom('```html\n<h2>Fees</h2>\n<p onclick="x()">It is <span data-locked="fact">INR 1</span>.</p><script>x</script><h2>More</h2>\n```'),
    '<p>It is <span data-locked="fact">INR 1</span>.</p><h3>More</h3>');
});

test('figures that aren\'t in the facts are found', () => {
  const known = ['INR 1,53,000', 'NAAC A+', '2 years', '2026'];
  assert.deepEqual(figuresToCheck('<p>In 2026 it costs ₹1,53,000 for 2 years, NAAC A+.</p>', known), []);
  assert.deepEqual(figuresToCheck('<p>It costs INR 1,75,000, or 45% less, NAAC A++, with A+ too, 45%.</p>', known), ['1,75,000', '45', 'A++']);
});

// ---------------------------------------------------------------- on the server
let t, gemini, senior, admin, intern, mba;
const claude = { requests: [], answer: null };
before(async () => {
  t = await startTestApp();
  gemini = await startGemini();
  config.gemini.apiKey = 'test-gemini-key';
  senior = await t.createUser('Senior Section', 'senior');
  admin = await t.createUser('Admin Section', 'admin');
  intern = await t.createUser('Intern Section', 'intern');
  setAnthropicClient({ messages: { create: async (body, options) => {
    claude.requests.push({ body, options });
    if (claude.answer instanceof Error) throw claude.answer;
    return { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: claude.answer.text }], stop_reason: claude.answer.stop || 'end_turn', usage: { input_tokens: 5000, output_tokens: 1000 } };
  } } });
  [mba] = (await t.query(`
    SELECT pr.id, pr.university_id, un.short_name FROM programs pr JOIN universities un ON un.id = pr.university_id
    WHERE 'NMIMS' = ANY(un.aliases) AND pr.program = 'MBA' AND pr.specialization IS NULL ORDER BY pr.mode DESC, pr.id LIMIT 1
  `)).rows;
  await addPage('NMIMS Online MBA', 'The fees of the NMIMS Online MBA are paid per semester.', [['fee', 'INR 1,79,000', 'total', '179000'], ['duration', '2 years', '', '24'], ['naac', 'A++', '', 'A++', false]]);
  await addPage('NMIMS Online MBA Finance', 'NMIMS fees again, on another page.', [['duration', '3 years', '', '36'], ['fee', 'INR 1,79,000', 'total', '179000']]);
});
after(async () => { setAnthropicClient(null); await gemini.close(); await t.close(); });
beforeEach(() => {
  claude.requests = [];
  claude.answer = { text: '<p>The fee is <span data-locked="fact">INR 1,79,000</span>.</p>' };
  Object.assign(gemini, { requests: [], failures: [] });
  __setGeminiRetryDelaysForTests([1]);
});

async function addPage(title, text, facts) {
  const { rows: [page] } = await t.query(`
    INSERT INTO kb_pages (source, drive_file_id, page_type, title, university_id, program_id, status) VALUES ('drive', $1, 'course', $1, $2, $3, 'indexed') RETURNING id
  `, [title, mba.university_id, mba.id]);
  await t.query('INSERT INTO kb_sections (page_id, position, heading, text, token_count, embedding) VALUES ($1, 0, $2, $3, 10, $4::vector)', [page.id, title, text, `[${embeddingOf(text).join(',')}]`]);
  for (const [type, value, unit, normalized, found = true] of facts) {
    await t.query(`
      INSERT INTO kb_facts (source_page_id, university_id, program_id, fact_type, value, normalized_value, unit_or_period, source_quote, quote_found)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'x', $8)
    `, [page.id, mba.university_id, mba.id, type, value, normalized, unit, found]);
  }
}

async function blogInReview() {
  const { body: { blog: { id } } } = await t.api(senior, 'POST', '/api/blogs', { topic: 'What does the NMIMS Online MBA cost?', keyword: 'nmims online mba fees' });
  const step = async (method, path, body) => {
    const { version } = (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
    const r = await t.api(senior, method, `/api/blogs/${id}${path}`, { version, ...body });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  await step('PUT', '', { changes: { angle: 'Fees first' } });
  await step('POST', '/actions', { action: 'approve_topic' });
  await step('POST', '/actions', { action: 'start_writing' });
  await step('PUT', '', { changes: { body: '<h2>Fees</h2><p>Old.</p><h2>Exams</h2><p>Online.</p>' } });
  return id;
}
const ask = (id, body = {}, user = senior) => t.api(user, 'POST', `/api/blogs/${id}/sections/rewrite`, { heading: 'Fees', html: '<p>It costs 99,000, <span data-locked="fact">EMI from INR 7,000</span>.</p>', ...body });

test('Claude gets our facts and pages, and its text comes back without anything being saved', async () => {
  const id = await blogInReview();
  const stored = (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
  const r = await ask(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.html, claude.answer.text);
  assert.deepEqual(r.body.figuresToCheck, []);
  assert.deepEqual(r.body.sources.map(s => s.title).sort(), ['NMIMS Online MBA', 'NMIMS Online MBA Finance']);
  assert.ok(r.body.costInr > 0);

  const [{ body, options }] = claude.requests;
  assert.equal(body.model, 'claude-opus-5-6');
  assert.deepEqual(body.output_config, { effort: 'medium' });
  assert.ok(!('temperature' in body) && !('thinking' in body), 'this model refuses both');
  assert.equal(options.maxRetries, 0, 'someone is waiting, and the web host gives up after 2 minutes');
  assert.ok(options.timeout < 120000);
  const [brief, asked] = body.messages[0].content.map(c => c.text);
  assert.match(brief, /nmims online mba fees/);
  assert.match(brief, /"sections":\["Fees","Exams"\]/);
  const part = (name) => new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(asked)[1];
  const facts = JSON.parse(part('facts'));
  assert.deepEqual(facts.map(f => f.value), ['INR 1,79,000'], 'once, though two pages have it; not the one without a source');
  assert.deepEqual(JSON.parse(part('pages_disagree')).map(f => f.value).sort(), ['2 years', '3 years']);
  assert.deepEqual(r.body.disagreed.map(f => f.value).sort(), ['2 years', '3 years']);
  assert.deepEqual(JSON.parse(part('protected')), ['EMI from INR 7,000']);
  assert.match(part('pages'), /paid per semester/);
  assert.match(part('section_now'), /99,000/);

  const now = (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
  assert.equal(now.version, stored.version);
  assert.equal(now.body, stored.body);
  assert.ok(now.costInr > stored.costInr, 'its cost shows with the blog');
  assert.equal((await t.query('SELECT count(*)::int AS n FROM kb_usage WHERE step = \'search\'')).rows[0].n, 1);
});

test('a section about no university in particular gets every university\'s facts, of the kind it is about', async () => {
  const program = (id, name, mode, more = {}) => ({ id, program: name, mode, status: 'active', specialization: null, ...more });
  const programs = [
    program(1, 'MBA', 'online'), program(2, 'MBA', 'distance'), program(3, 'MCA', 'online'), program(4, 'MBA', 'online', { specialization: 'Finance' }),
    program(5, 'MBA', 'online', { status: 'inactive' }), program(6, 'Executive MBA', 'online')
  ];
  assert.deepEqual(programsEverywhere('Which online MBA is the cheapest?', programs), [1]);
  assert.deepEqual(programsEverywhere('Online MBA vs Distance MBA', programs), [1, 2]);
  assert.deepEqual(programsEverywhere('Is an executive MBA worth it?', programs), [6]);
  assert.deepEqual(programsEverywhere('How to choose a university', programs), []);

  assert.deepEqual(factTypesFor('Our picks compared', 'Cheapest online MBA in India'), ['fee'], 'the heading doesn\'t say, the title does');
  assert.deepEqual(factTypesFor('Who can apply?', 'Cheapest online MBA in India'), ['eligibility']);

  const facts = (types) => listFactsForWriting({ pageIds: [], programIds: [], everywhereIds: [mba.id], types });
  assert.deepEqual((await facts(['fee'])).map(f => f.value), ['INR 1,79,000']);
  assert.deepEqual((await facts(['duration'])).map(f => f.status), ['conflict', 'conflict']);
  assert.deepEqual(await facts([]), []);
});

test('a figure that Claude didn\'t get from the facts is pointed out', async () => {
  claude.answer = { text: '<p>It costs INR 1,79,000, not INR 99,000 or 2 years, with EMI from INR 7,000.</p>' };
  const r = await ask(await blogInReview());
  assert.deepEqual(r.body.figuresToCheck, ['99,000', '2'], 'the old text\'s own figure, and one our pages disagree on');
});

test('an answer that can\'t be used is an error, but still counts as paid', async () => {
  const id = await blogInReview();
  const cost = async () => (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog.costInr;
  for (const [answer, message] of [
    [{ text: '<p>Half a sen', stop: 'max_tokens' }, /wasn't complete/],
    [{ text: '', stop: 'refusal' }, /declined/],
    [{ text: '<h2>Fees</h2>' }, /wasn't complete/]
  ]) {
    const paid = await cost();
    claude.answer = answer;
    const r = await ask(id);
    assert.equal(r.status, 502);
    assert.match(r.body.error, message);
    assert.match(r.body.error, /Your text wasn't changed/);
    assert.ok(await cost() > paid);
  }
  claude.answer = new Error('overloaded');
  const r = await ask(id);
  assert.equal(r.status, 502);
  assert.doesNotMatch(r.body.error, /overloaded/);
});

test('without the knowledge base nothing is written', async () => {
  const id = await blogInReview();
  gemini.failures.push(503, 503);
  let r = await ask(id);
  assert.equal(r.status, 502);
  assert.match(r.body.error, /couldn't be searched just now.*Your text wasn't changed/);
  config.gemini.apiKey = '';
  r = await ask(id);
  config.gemini.apiKey = 'test-gemini-key';
  assert.match(r.body.error, /key/);
  assert.equal(claude.requests.length, 0);
});

test('only someone who may change the blog can ask, and only for a section', async () => {
  const id = await blogInReview();
  assert.equal((await ask(id, {}, intern)).status, 403);
  assert.equal((await ask(id, { html: 5 })).status, 400);
  assert.equal((await ask(id, { html: 'x'.repeat(40001) })).status, 400);
  assert.equal((await ask(99999)).status, 404);
  const { body: { blog: suggested } } = await t.api(senior, 'POST', '/api/blogs', { topic: 'Another topic' });
  assert.equal((await ask(suggested.id)).status, 409, 'there is no text yet');
  assert.equal(claude.requests.length, 0);
  assert.equal((await ask(id, { heading: '', html: '' }, admin)).status, 200, 'an empty introduction is fine');
  assert.match(claude.requests[0].body.messages[0].content[1].text, /the introduction/);
});
