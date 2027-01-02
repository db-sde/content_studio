// Content Studio writes a blog (server/blogDrafting/steps.js, server/ai/blogDraft.js): from an approved topic to a draft for
// the Senior, with figures only from our own facts, and again when the Senior sends it back. Google finds nothing here: what
// comes from there is in blogGoogle.test.js and blogWeb.test.js. Claude, Gemini and DataForSEO are stand-ins; what happens when a run stops halfway is in blogDrafting.test.js.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { startTestApp } from './helpers/testApp.js';
import { startDataForSeo } from './helpers/dataForSeoStub.js';
import { startGemini } from './helpers/geminiStub.js';
import { addKbPage, nmimsMba } from './helpers/kbPages.js';
import { config } from '../server/config.js';
import { bestFit } from '../server/ai/blogDraft.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';
import { draftBlogs } from '../server/blogDrafting/run.js';
import { questionsFor } from '../server/blogDrafting/material.js';
import { MAX_DRAFTING_TRIES } from '../src/config/blogs.js';

const OUTLINE = {
  google: { most_cover: [], gap: '' },
  title: 'What the NMIMS Online MBA Costs',
  introduction: ['What the fee is'],
  sections: [
    { heading: 'NMIMS online MBA fees', points: ['The total fee'], words: 200 },
    { heading: 'FAQs', points: ['Questions'], words: 200 },
    { heading: 'Exams & results', points: ['How exams work'], words: 9000 }
  ]
};
const TITLE = 'NMIMS Online MBA Fees: Total Cost, Plans and What You Get';
const META = 'Your guide to the NMIMS online MBA fees: what the total covers, how paying per semester works, and which extra costs to plan for before you apply now.';
const REST = {
  faq: [{ question: 'Can I pay in parts?', answer: 'Yes, per semester.' }, { question: 'What does an exam cost?', answer: 'INR 500 each.' }],
  seo_titles: ['NMIMS Fees', TITLE, `${TITLE} for 45% Less`], meta_descriptions: ['Fees.', META], slug: 'NMIMS online MBA fees', summary: 'What it costs, and what you get.'
};
const FEE = '<p>The total is <span data-locked="fact">INR 1,79,000</span>.</p>';

// What Claude answers to each kind of request: the answer, an error, or { stop, text }. `part(heading, prompt)`.
const claude = {};
const KINDS = { sections: 'outline', claims: 'check', links: 'links' };
const kindOf = ({ output_config: { format } }) => (!format ? 'part' : KINDS[Object.keys(format.schema.properties).find(key => KINDS[key])] || 'rest');
const promptOf = ({ messages: [{ content }] }) => (typeof content === 'string' ? content : content.at(-1).text);
const tagIn = (text, name) => new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(text)?.[1];
async function answerTo(body, options) {
  const [kind, prompt] = [kindOf(body), promptOf(body)];
  const heading = /Write the section "(.+?)"/.exec(prompt)?.[1] || 'introduction';
  claude.requests.push({ kind, heading, prompt, body, options });
  const answer = kind === 'part' ? claude.part(heading, prompt) : claude[kind];
  if (answer instanceof Error) throw answer;
  const { stop = 'end_turn', text = typeof answer === 'string' ? answer : JSON.stringify(answer) } = answer.stop ? answer : {};
  return { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], stop_reason: stop, usage: { input_tokens: 1000, output_tokens: 500 } };
}
const claudeError = (status, message) => Anthropic.APIError.generate(status, { type: 'error', error: { type: 'x', message } }, message, new Headers());

let t, gemini, seo, senior;
before(async () => {
  t = await startTestApp();
  gemini = await startGemini();
  seo = await startDataForSeo();
  config.gemini.apiKey = 'test-gemini-key';
  senior = await t.createUser('Senior Writer', 'senior');
  setAnthropicClient({ messages: { stream: (body, options) => ({ finalMessage: () => answerTo(body, options) }) } });
  const mba = await nmimsMba(t);
  await addKbPage(t, mba, { title: 'NMIMS Online MBA', text: 'The fees of the NMIMS Online MBA are paid per semester.', facts: [['fee', 'INR 1,79,000', 'total', '179000'], ['duration', '2 years', '', '24']] });
  await addKbPage(t, mba, { title: 'NMIMS Online MBA Finance', text: 'NMIMS exams are taken online.', facts: [['duration', '3 years', '', '36'], ['fee', 'INR 1,79,000', 'total', '179000']] });
});
after(async () => { setAnthropicClient(null); await seo.close(); await gemini.close(); await t.close(); });
beforeEach(async () => {
  await t.query('DELETE FROM blogs');
  await t.query('DELETE FROM generation_logs');
  Object.assign(claude, { requests: [], outline: OUTLINE, rest: REST, check: { claims: [] }, part: (heading) => (heading === 'introduction' ? '<p>Here is what it costs.</p>' : FEE) });
});

const get = async (id) => (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
const act = async (id, action, message) => t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action, version: (await get(id)).version, message });
async function approvedTopic(topic = 'What does the NMIMS Online MBA cost?') {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic, keyword: 'nmims online mba fees' })).body.blog;
  await t.api(senior, 'PUT', `/api/blogs/${id}`, { version: 1, changes: { angle: 'Every rupee, for someone who works' } });
  assert.equal((await act(id, 'approve_topic')).status, 200);
  return id;
}
const headings = () => claude.requests.filter(r => r.kind === 'part').map(r => r.heading);

test('an approved topic becomes a whole draft', async () => {
  const id = await approvedTopic();
  assert.deepEqual(await draftBlogs(), { finished: 1, log: 'Blogs drafted: 1.' });
  const blog = await get(id);
  assert.equal(blog.stage, 'senior_review');
  assert.equal(blog.title, OUTLINE.title);
  assert.equal(blog.body, `<p>Here is what it costs.</p><h2>NMIMS online MBA fees</h2>${FEE}<h2>Exams &amp; results</h2>${FEE}`, 'the FAQ isn\'t a section of the text');
  assert.deepEqual([blog.seo_title, blog.meta_description, blog.slug, blog.summary], [TITLE, META, 'nmims-online-mba-fees', REST.summary]);
  assert.deepEqual(blog.faq.map(q => q.question), ['Can I pay in parts?'], 'not the one with a figure that isn\'t ours');
  assert.equal(blog.before, null);
  assert.ok(blog.costInr > 0);
  assert.equal((await t.query("SELECT count(*)::int AS n FROM generation_logs WHERE draft_id = $1 AND page_type = 'automated_blog'", [`blog_${id}`])).rows[0].n, 8, 'six by Claude, and two searches');
  assert.deepEqual(blog.factCheck.result.claims.map(c => [c.figure, c.status]), [['1,79,000', 'skipped'], ['1,79,000', 'skipped']], 'and its facts are checked');
  assert.equal(blog.factCheck.textKey, blog.text_key);
  assert.deepEqual(blog.links.result, { links: [], live: 0 }, 'none of our pages is live, so none is suggested');
  assert.deepEqual([blog.overlap.result.parts, blog.overlap.textKey], [[], blog.wording_key], 'and it\'s compared with our pages');
  assert.equal((await act(id, 'send_to_admin')).status, 200, 'nothing is missing');
});

test('Claude gets our facts, and the parts share what stays the same', async () => {
  await approvedTopic();
  await draftBlogs();
  assert.deepEqual(claude.requests.map(r => r.kind), ['outline', 'part', 'part', 'part', 'rest', 'check']);
  for (const { body, options } of claude.requests) {
    assert.equal(body.model, 'claude-opus-5-6');
    assert.equal(body.output_config.effort, 'medium');
    assert.ok(!('temperature' in body) && !('thinking' in body), 'this model refuses both');
    assert.ok(options.signal instanceof AbortSignal && options.timeout > 0, 'no request can hang forever');
  }
  const [outline, ...parts] = claude.requests;
  assert.deepEqual(JSON.parse(tagIn(outline.prompt, 'facts')).map(f => f.value), ['INR 1,79,000'], 'once, though two pages have it');
  assert.deepEqual(JSON.parse(tagIn(outline.prompt, 'pages_disagree')).map(f => f.value).sort(), ['2 years', '3 years']);
  assert.match(tagIn(outline.prompt, 'pages'), /paid per semester/);
  assert.match(tagIn(outline.prompt, 'blog'), /Every rupee, for someone who works/);
  assert.equal(tagIn(outline.prompt, 'request'), undefined);

  const [introduction, fees, exams] = parts;
  assert.deepEqual(headings(), ['introduction', 'NMIMS online MBA fees', 'Exams & results']);
  for (const part of [fees, exams]) {
    assert.deepEqual(part.body.system, introduction.body.system);
    assert.deepEqual(part.body.messages[0].content[0], introduction.body.messages[0].content[0], 'or every part pays for the facts in full');
  }
  assert.ok(introduction.body.messages[0].content[0].cache_control);
  assert.match(tagIn(exams.prompt, 'written_so_far'), /## NMIMS online MBA fees\nThe total is INR 1,79,000/);
  assert.match(exams.prompt, /About 450 words/, 'never longer than a section may be');
  const check = claude.requests.at(-1);
  assert.match(tagIn(check.prompt, 'pages'), /paid per semester/, 'the fact check gets the same pages');
  assert.deepEqual(Object.keys(JSON.parse(tagIn(outline.prompt, 'pages'))[0]), ['page', 'heading', 'text'], 'without what only the app needs');
});

test('a part with a figure that isn\'t ours is written once more, and only once', async () => {
  const id = await approvedTopic();
  claude.part = (heading, prompt) => (heading === 'NMIMS online MBA fees' && !prompt.includes('<your_text>') ? '<p>It costs INR 99,000, or 45% less.</p>' : FEE);
  await draftBlogs();
  const again = claude.requests.filter(r => r.prompt.includes('<your_text>'));
  assert.equal(again.length, 1);
  assert.match(again[0].prompt, /aren't in <facts>: 99,000, 45\. Write it again/);
  assert.doesNotMatch((await get(id)).body, /99,000/);

  const stubborn = await approvedTopic();
  claude.requests = [];
  claude.part = () => '<p>It costs INR 99,000.</p>';
  await draftBlogs();
  assert.equal(headings().length, 6, 'each part twice, no more');
  assert.equal((await get(stubborn)).stage, 'senior_review', 'a person looks at it from here');
});

test('a draft comes with links to live pages, for the Senior to decide on', async () => {
  const url = 'https://degreebaba.com/nmims-online-mba/';
  await t.query("UPDATE kb_pages SET wp_status = 'live', wp_url = $1 WHERE title = 'NMIMS Online MBA'", [url]);
  try {
    claude.links = { links: [{ line: 1, words: 'what it costs', page: 1 }] };
    const id = await approvedTopic();
    await draftBlogs();
    assert.deepEqual(claude.requests.map(r => r.kind).slice(-2), ['check', 'links']);
    const { stage, body, links } = await get(id);
    assert.equal(stage, 'senior_review');
    assert.deepEqual(links.result, { links: [{ url, title: 'NMIMS Online MBA', type: 'course', line: 'Here is what it costs.', words: 'what it costs', live: true, dropped: false }], live: 1 });
    assert.ok(!body.includes('<a '), 'nothing is linked before a person says so');
  } finally {
    await t.query("UPDATE kb_pages SET wp_status = 'not_live', wp_url = NULL");
  }
});

test('two blogs never get the same web address', async () => {
  const slugs = [];
  for (let i = 0; i < 3; i++) {
    const id = await approvedTopic();
    await draftBlogs();
    slugs.push((await get(id)).slug);
  }
  assert.deepEqual(slugs, ['nmims-online-mba-fees', 'nmims-online-mba-fees-2', 'nmims-online-mba-fees-3']);
});

test('a Senior sends a draft back: it\'s written again with the note, and the text before is kept', async () => {
  const id = await approvedTopic();
  await draftBlogs();
  const first = await get(id);
  assert.equal((await act(id, 'redraft')).status, 400, 'what should change?');
  const sent = await act(id, 'redraft', 'Add how to pay by EMI');
  assert.deepEqual([sent.status, sent.body.blog.stage, sent.body.blog.body], [200, 'drafting', first.body]);
  assert.equal((await t.api(senior, 'PUT', `/api/blogs/${id}`, { version: sent.body.blog.version, changes: { title: 'x' } })).status, 403);

  claude.requests = [];
  claude.outline = { ...OUTLINE, title: 'NMIMS Online MBA Fees and EMI' };
  claude.part = () => '<p>New text.</p>';
  assert.equal((await draftBlogs()).finished, 1);
  assert.ok(claude.requests.length >= 5, 'the first draft\'s steps don\'t count for this one');
  for (const { body } of claude.requests.filter(r => r.kind !== 'check')) {
    const all = JSON.stringify(body.messages);
    assert.match(all, /<request>\\nAdd how to pay by EMI/);
    assert.match(all, /<draft_before>/);
  }
  const second = await get(id);
  assert.deepEqual([second.stage, second.title, second.slug], ['senior_review', 'NMIMS Online MBA Fees and EMI', first.slug]);
  assert.match(second.body, /New text/);
  assert.deepEqual([second.before.title, second.before.body, second.before.note, second.before.by], [first.title, first.body, 'Add how to pay by EMI', 'Senior Writer']);

  // And once more: the text before is now the second one.
  await act(id, 'redraft', 'Shorter');
  await draftBlogs();
  assert.equal((await get(id)).before.body, second.body);
});

test('a blog isn\'t written again while someone\'s changes in the Google Doc are waiting, or over someone else\'s', async () => {
  const id = await approvedTopic();
  await draftBlogs();
  const { version } = await get(id);
  await t.query("INSERT INTO blog_docs (blog_id, drive_hash) VALUES ($1, 'x')", [id]);
  const waiting = await act(id, 'redraft', 'Shorter');
  assert.deepEqual([waiting.status, waiting.body.code], [409, 'doc_changed']);
  await t.query('DELETE FROM blog_docs');
  await t.api(senior, 'PUT', `/api/blogs/${id}`, { version, changes: { title: 'Changed' } });
  const late = await t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action: 'redraft', version, message: 'Shorter' });
  assert.deepEqual([late.status, late.body.code], [409, 'changed_elsewhere']);
  assert.equal((await get(id)).stage, 'senior_review');
});

test('when Claude can\'t write, the board says why; what was paid for is counted and not paid for again', async () => {
  const id = await approvedTopic();
  const problemWith = async (answer) => {
    claude.rest = answer;
    await draftBlogs();
    return (await get(id)).drafting;
  };
  const written = () => t.query("SELECT count(*)::int AS n FROM generation_logs WHERE field_key = 'faq_and_seo'").then(r => r.rows[0].n);
  for (let i = 0; i < MAX_DRAFTING_TRIES + 1; i++) {
    assert.deepEqual(await problemWith(claudeError(529, 'Overloaded')), { stage: 'drafting', doing: '', problem: 'Claude is busy or couldn\'t be reached.', stopped: false });
  }
  assert.match((await problemWith(claudeError(400, 'Your credit balance is too low to access the Anthropic API.'))).problem, /run out of credit/);
  assert.match((await problemWith(claudeError(401, 'invalid x-api-key'))).problem, /didn't accept the key/);
  assert.equal((await problemWith(new Anthropic.APIConnectionError({}))).stopped, false);
  assert.equal(await written(), 0);

  assert.match((await problemWith({ stop: 'schema_enforcement_failed', text: '{"faq"' })).problem, /wasn't in the form/);
  assert.match((await problemWith({ stop: 'max_tokens', text: '{"faq"' })).problem, /cut off/);
  assert.equal(await written(), 2);
  const last = await problemWith(new Anthropic.APIUserAbortError());
  assert.match(last.problem, /broke off, or took too long/);
  assert.equal(last.stopped, true, 'these may have cost something, so a person decides');
  assert.equal(claude.requests.filter(r => r.kind === 'outline').length, 1, 'the outline and the parts were kept');
  assert.equal(headings().length, 3);
});

test('when the fact check doesn\'t work, the draft is kept, and a person can go on without it', async () => {
  const id = await approvedTopic();
  claude.check = { stop: 'refusal', text: '' };
  await draftBlogs();
  const stuck = await get(id);
  assert.deepEqual([stuck.stage, stuck.title, stuck.factCheck], ['checks', OUTLINE.title, null]);
  assert.match(stuck.drafting.problem, /declined/);
  const { body: { blog } } = await act(id, 'take_over');
  assert.deepEqual([blog.stage, blog.body], ['senior_review', stuck.body]);

  const other = await approvedTopic();
  await draftBlogs();
  claude.check = { claims: [] };
  claude.requests = [];
  await draftBlogs();
  assert.equal((await get(other)).stage, 'senior_review');
  assert.deepEqual(claude.requests.map(r => r.kind), ['check'], 'only the check is asked and paid for again');
});

test('without the knowledge base nothing is written', async () => {
  const id = await approvedTopic();
  config.gemini.apiKey = '';
  await draftBlogs();
  config.gemini.apiKey = 'test-gemini-key';
  assert.match((await get(id)).drafting.problem, /GEMINI_API_KEY/);
  assert.equal(claude.requests.length, 0);
});

test('a person who takes over gets what was written so far', async () => {
  const id = await approvedTopic();
  claude.part = (heading) => (heading === 'Exams & results' ? { stop: 'refusal', text: '' } : FEE);
  await draftBlogs();
  assert.match((await get(id)).drafting.problem, /declined/);
  const { body: { blog } } = await act(id, 'take_over');
  assert.deepEqual([blog.stage, blog.title, blog.body], ['senior_review', OUTLINE.title, `${FEE}<h2>NMIMS online MBA fees</h2>${FEE}<h2>Exams &amp; results</h2>`]);
});

test('what is looked up, and which of three texts is used', () => {
  const blog = { topic: 'Cheapest online MBA in India', angle: 'For people who work', keywords: [{ keyword: 'cheapest online mba', role: 'primary' }] };
  assert.deepEqual(questionsFor(blog), { questions: ['Cheapest online MBA in India', 'For people who work', 'cheapest online mba'], types: ['fee'] });
  const outline = { sections: [{ heading: 'How exams work', points: ['Who can apply'] }] };
  assert.deepEqual(questionsFor(blog, { outline, note: 'Add NMIMS' }), {
    questions: ['Cheapest online MBA in India. How exams work', 'Add NMIMS'], types: ['fee', 'eligibility', 'exam_mode']
  });

  const size = { min: 5, max: 8 };
  assert.equal(bestFit(['abc', 'abcdef', 'abcdefg'], size), 'abcdef');
  assert.equal(bestFit(['a', 'abcdefghi'], size), 'abcdefghi');
  assert.equal(bestFit([], size), '');
});
