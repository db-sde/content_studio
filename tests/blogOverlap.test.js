// Text of a blog that one of our own pages, or another automated blog, already has word for word (server/ai/blogOverlap.js):
// found wherever it is, while a blog that is only about the same thing stays clean. Gemini is a stand-in.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '@tiptap/pm/model';
import { startTestApp } from './helpers/testApp.js';
import { embeddingOf, startGemini } from './helpers/geminiStub.js';
import { addKbPage, nmimsMba } from './helpers/kbPages.js';
import { config } from '../server/config.js';
import { findSectionsToCompare } from '../server/repositories/kbRepo.js';
import { repeatsLine } from '../src/blogs/boardRules.js';
import { describeText, missingKeywords } from '../src/blogs/blogText.js';
import { repeatsNow } from '../src/blogs/repeats.js';
import { repeatOf } from '../src/config/blogs.js';
import { passagesIn } from '../src/utils/sameWords.js';

// ---------------------------------------------------------------- counting
const runsOf = (text) => {
  const words = text.toLowerCase().match(/[a-z0-9]+/g);
  return new Set(words.slice(7).map((_, i) => words.slice(i, i + 8).join(' ')));
};

test('eight words in a row are a repeat, whatever the punctuation, and fewer aren\'t', () => {
  const page = runsOf('Pay the fee online before the last date, or a late fee is added to it.');
  assert.deepEqual(passagesIn('First: “Pay the fee ONLINE,\nbefore the last date” or else.', page), [{ text: 'Pay the fee ONLINE,\nbefore the last date” or', words: 9 }]);
  assert.deepEqual(passagesIn('Pay the fee online before the last day.', page), []);
  assert.deepEqual(passagesIn('Pay the fee.', page), []);
  assert.deepEqual(passagesIn('Pay the fee online before the last date. No. Fee online before the last date, or a late fee.', page).map(p => p.words), [8, 10], 'two places');
});

test('a person looks at a part when enough of it is the same', () => {
  const look = (words, ...passages) => repeatOf({ words, passages: passages.map(n => ({ words: n })) });
  assert.deepEqual(look(200, 30), { percent: 15, look: true });
  assert.deepEqual(look(200, 14, 14), { percent: 14, look: false });
  assert.deepEqual(look(200, 15, 15), { percent: 15, look: true });
  assert.deepEqual(look(30, 9), { percent: 30, look: false }, 'one phrase in a short part');
  assert.deepEqual(look(2000, 40), { percent: 2, look: true }, 'a whole paragraph in a long part');
});

// ---------------------------------------------------------------- on the server
const COPIED = 'Students submit the scanned mark sheets through the portal, and a counsellor calls them within two working days to explain which papers are still missing and how the first instalment can be paid.';
const OWN = 'Working people often ask how admission goes. Keep your documents ready before you start, because the portal wants all of them in one sitting. A counsellor then goes through them with you.';
const REST = 'Classes are held on weekends, so most people keep their job. Recordings stay open until the exam, which helps when a project at work takes longer than planned.';
const PAGE = `## Admission\nThe steps are simple. ${COPIED} After that, the seat is confirmed.\n\n| Course | Fee |\n| --- | --- |\n| Online MBA for working people in every state of India today | INR 1,79,000 |`;
const html = (...sections) => sections.map(([heading, ...lines]) => `${heading ? `<h2>${heading}</h2>` : ''}${lines.map(text => `<p>${text}</p>`).join('')}`).join('');

let t, gemini, senior, second, intern, mba;
before(async () => {
  t = await startTestApp();
  gemini = await startGemini();
  config.gemini.apiKey = 'test-gemini-key';
  [senior, second, intern] = [await t.createUser('Senior Overlap', 'senior'), await t.createUser('Second Overlap', 'senior'), await t.createUser('Intern Overlap', 'intern')];
  mba = await nmimsMba(t);
});
after(async () => { config.blogs.drafting = true; await gemini.close(); await t.close(); });
beforeEach(async () => {
  config.blogs.drafting = false; // it's there while the drafts are switched off
  await t.query('DELETE FROM blogs');
  await t.query('DELETE FROM kb_pages');
});

const get = async (id) => (await t.api(senior, 'GET', `/api/blogs/${id}`)).body.blog;
const save = async (id, changes) => assert.equal((await t.api(senior, 'PUT', `/api/blogs/${id}`, { version: (await get(id)).version, changes })).status, 200);
async function blogWith(body, more = {}) {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic: 'Admission to an online MBA', keyword: 'online mba admission' })).body.blog;
  await save(id, { angle: 'For people who work' });
  for (const action of ['approve_topic', 'start_writing']) assert.equal((await t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action, version: (await get(id)).version })).status, 200);
  await save(id, { title: 'How admission goes', body, ...more });
  return id;
}
async function compare(id) {
  const r = await t.api(senior, 'POST', `/api/blogs/${id}/overlap`, { version: (await get(id)).version });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  for (let i = 0; i < 200; i++) {
    const { check } = (await t.api(senior, 'GET', `/api/blogs/${id}/overlap`)).body;
    if (!check.running) return check;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('It never ended.');
}
const onBoard = async (id) => (await t.api(senior, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id);

test('a paragraph from one of our pages is found, and a blog about the same thing stays clean', async () => {
  await addKbPage(t, mba, { title: 'NMIMS Online MBA', text: PAGE, url: 'https://degreebaba.com/nmims-online-mba/' });
  const clean = await blogWith(html(['', REST], ['How admission goes', OWN]));
  assert.deepEqual((await get(clean)).overlap, null);
  assert.deepEqual((await compare(clean)).result, { words: 60, parts: [] });
  await t.query("UPDATE blogs SET stage = 'rejected' WHERE id = $1", [clean]); // the next one has some of its text

  const id = await blogWith(html(['', REST], ['Fees &amp; admission', OWN, COPIED.replace('scanned', '<strong>scanned</strong>')]));
  const check = await compare(id);
  assert.equal(check.problem, null);
  assert.deepEqual(check.result.parts, [{
    heading: 'Fees & admission', faq: false, words: 65, passages: [{ text: COPIED.slice(0, -1), words: 33 }],
    source: { title: 'NMIMS Online MBA', type: 'course', url: 'https://degreebaba.com/nmims-online-mba/' }
  }]);
  assert.equal(check.textKey, (await get(id)).wording_key);
  assert.deepEqual([(await onBoard(clean)).parts_repeated, (await onBoard(id)).parts_repeated], [0, 1]);
  await save(id, { title: 'Admission', seo_title: 'Admission', meta_description: 'How it goes.', summary: 'All of it.' });
  assert.equal((await get(id)).wording_key, check.textKey);
  assert.equal((await onBoard(id)).parts_repeated, 1, 'a Senior fills these in after the check');
  await save(id, { body: html(['Fees', OWN]) });
  assert.equal((await onBoard(id)).parts_repeated, 0, 'the text changed, so nobody knows');
});

test('it\'s found on a page that isn\'t among the closest by meaning', async () => {
  const filler = Array.from({ length: 300 }, (_, i) => `filler${i}`).join(' ');
  await addKbPage(t, mba, { title: 'A long page', text: `${filler}\n\n${COPIED}` });
  const mixed = COPIED.replace(/[.,]/g, '').split(' ').reverse().join(' ');
  for (let i = 0; i < 10; i++) await addKbPage(t, mba, { title: `Close ${i}`, text: `${mixed} ${i}` });
  const closest = await findSectionsToCompare({ embeddings: [embeddingOf(COPIED)], phrases: [] });
  assert.equal(closest.length, 10);
  assert.ok(!closest.some(s => s.title === 'A long page'));
  const { result } = await compare(await blogWith(html(['Admission', COPIED])));
  assert.deepEqual(result.parts.map(p => p.source.title), ['A long page']);
});

test('tables and pages that were taken out don\'t count, and the FAQ does', async () => {
  const id = await addKbPage(t, mba, { title: 'NMIMS Online MBA', text: PAGE });
  const table = '<table><tbody><tr><td><p>Online MBA for working people in every state of India today</p></td><td><p>INR 1,79,000</p></td></tr></tbody></table>';
  const blog = await blogWith(`<p>${REST}</p>${table}`, { faq: [{ question: 'What happens then?', answer: COPIED }] });
  const { parts } = (await compare(blog)).result;
  assert.deepEqual(parts.map(p => [p.faq, p.words, p.passages[0].words]), [[true, 36, 33]]);
  await t.query("UPDATE kb_pages SET status = 'removed' WHERE id = $1", [id]);
  assert.deepEqual((await compare(blog)).result.parts, []);
});

test('two blogs that aren\'t published yet are compared, too', async () => {
  const first = await blogWith(html(['', REST], ['Steps', COPIED]), { title: 'The first one' });
  const second = await blogWith(html(['What to do', OWN, COPIED]));
  const { result } = await compare(second);
  assert.deepEqual(result.parts.map(p => [p.heading, p.source]), [['What to do', { title: 'The first one', type: 'unpublished', url: null }]], 'and not with itself');
  await t.query("UPDATE blogs SET stage = 'rejected' WHERE id = $1", [first]);
  assert.deepEqual((await compare(second)).result.parts, []);
});

test('a comparison that failed keeps what was found, and says why', async () => {
  await addKbPage(t, mba, { title: 'NMIMS Online MBA', text: PAGE });
  const id = await blogWith(html(['Admission', COPIED]));
  await compare(id);
  gemini.failures.push(400);
  const failed = await compare(id);
  assert.match(failed.problem, /Gemini refused/);
  assert.equal(failed.result.parts.length, 1);
});

test('who may compare a blog, and which', async () => {
  const id = await blogWith(html(['Admission', OWN]));
  const { version } = await get(id);
  assert.equal((await t.api(intern, 'POST', `/api/blogs/${id}/overlap`, { version })).status, 403);
  assert.equal((await t.api(intern, 'GET', `/api/blogs/${id}/overlap`)).status, 403);
  assert.equal((await t.api(second, 'POST', `/api/blogs/${id}/overlap`, { version: version - 1 })).body.code, 'changed_elsewhere');
  await save(id, { body: '' });
  assert.equal((await t.api(second, 'POST', `/api/blogs/${id}/overlap`, { version: version + 1 })).status, 409, 'there\'s no text yet');
});

// ---------------------------------------------------------------- in the editor
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' }, paragraph: { group: 'block', content: 'text*' }, heading: { group: 'block', content: 'text*', attrs: { level: { default: 2 } } }, text: {},
    table: { group: 'block', content: 'paragraph+' }
  }
});
const block = (type, text) => schema.node(type, null, [schema.text(text)]);
const docOf = (...blocks) => schema.node('doc', null, blocks);
const FOUND = {
  words: 120, parts: [
    { heading: 'Small', faq: false, words: 60, source: {}, passages: [{ text: 'one phrase that is the same by chance', words: 8 }] },
    { heading: 'Steps', faq: false, words: 40, source: {}, passages: [{ text: 'the first eight words are here for it', words: 8 }, { text: 'Send the form.\nThen wait for a call from us before you pay', words: 13 }] },
    { heading: '', faq: true, words: 20, source: {}, passages: [{ text: 'this answer is on another page of our own already', words: 10 }] }
  ]
};
const FAQ = [{ question: 'Why?', answer: 'This answer is on another page of our own, already.' }];

test('a repeat is shown where it is, and one that a person wrote differently is gone', () => {
  const doc = docOf(block('paragraph', 'One phrase that is the same by chance.'), block('heading', 'Steps'), schema.node('table', null, [block('paragraph', 'Send the form')]),
    block('paragraph', 'Now: the first eight words are here for it.'), block('paragraph', 'Send the form.'), block('paragraph', 'Then wait for a call from us before you pay.'));
  const { percent, parts } = repeatsNow(FOUND, doc, { faq: FAQ });
  assert.equal(percent, 33);
  assert.deepEqual(parts.map(p => [p.heading, p.percent, p.look, p.at && doc.textBetween(p.at.from, p.at.to, ' ')]), [
    ['Steps', 53, true, 'Send the form. Then wait for a call from us before you pay'], ['', 50, false, null], ['Small', 13, false, 'One phrase that is the same by chance']
  ]);
  const changed = repeatsNow(FOUND, docOf(block('paragraph', 'The first eight words are here for it.')), { faq: [] });
  assert.deepEqual([changed.percent, changed.parts.map(p => [p.heading, p.percent, p.look])], [7, [['Steps', 20, false]]]);
  assert.deepEqual(repeatsNow({ words: 0, parts: [] }, doc, { faq: [] }), { percent: 0, parts: [] });
});

test('which keywords aren\'t in the text, and what the board says', () => {
  const keywords = ['online MBA', 'admission date', 'UGC', ' '].map(keyword => ({ keyword, role: 'secondary' }));
  const blog = { keywords, title: 'Admission date', faq: [{ question: 'Valid?', answer: 'Yes, by UGC.' }] };
  assert.deepEqual(missingKeywords(blog, describeText(docOf(block('paragraph', 'An online MBA.')))).map(k => k.keyword), ['admission date']);
  assert.deepEqual([undefined, 0, 1, 2].map(n => repeatsLine({ parts_repeated: n })), ['', '', '1 part repeats our own text', '2 parts repeat our own text']);
});
