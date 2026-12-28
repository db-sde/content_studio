// The knowledge base's search (blog automation, phase 3): cutting documents into sections, giving each its
// embedding, and finding the right university's section for a question. Google and Gemini are stand-ins on
// this machine; the stand-in Gemini calls two texts alike when they share words.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startTestApp } from './helpers/testApp.js';
import { startGoogle } from './helpers/googleStub.js';
import { config } from '../server/config.js';
import { __setGoogleForTests } from '../server/integrations/googleDrive.js';
import { embedTexts, __setGeminiRetryDelaysForTests } from '../server/integrations/geminiEmbeddings.js';
import { cutIntoSections, tokensIn } from '../server/kb/sections.js';
import { syncDocumentList } from '../server/kb/documents.js';
import { indexDuePages } from '../server/kb/indexer.js';
import { searchKnowledgeBase } from '../server/kb/search.js';
import { kbBudgetStatus } from '../server/kb/budget.js';

const wordsIn = (text) => text.toLowerCase().match(/[a-z0-9]+/g) || [];

function embeddingOf(text) {
  const values = new Array(1536).fill(0);
  for (const word of wordsIn(text)) {
    let hash = 7;
    for (const ch of word.replace(/s$/, '')) hash = (hash * 31 + ch.charCodeAt(0)) % 1536;
    values[hash] += 1;
  }
  return values;
}

async function startGemini() {
  const gemini = { requests: [], failures: [], size: 1536 };
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, res) => {
    assert.equal(`${req.method} ${req.path}`, 'POST /models/gemini-embedding-001:batchEmbedContents');
    gemini.requests.push(req.body.requests);
    if (req.headers['x-goog-api-key'] !== 'test-gemini-key') {
      return res.status(400).json({ error: { code: 400, message: 'API key not valid.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } });
    }
    const failure = gemini.failures.shift();
    if (failure) return res.status(failure).json({ error: { code: failure, message: 'Try later' } });
    return res.json({ embeddings: req.body.requests.map(r => ({ values: embeddingOf(r.content.parts[0].text).slice(0, gemini.size) })) });
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  config.gemini.baseUrl = `http://127.0.0.1:${server.address().port}`;
  gemini.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return gemini;
}

let t, google, gemini;
before(async () => {
  t = await startTestApp();
  google = await startGoogle();
  gemini = await startGemini();
});
after(async () => { await gemini.close(); await google.close(); await t.close(); });

const kbDailyBudgetUsd = config.limits.kbDailyBudgetUsd;
beforeEach(async () => {
  await t.query('DELETE FROM kb_pages');
  await t.query('DELETE FROM kb_usage');
  google.reset();
  Object.assign(gemini, { requests: [], failures: [], size: 1536 });
  __setGeminiRetryDelaysForTests([1]);
  config.limits.kbDailyBudgetUsd = kbDailyBudgetUsd;
});

const TOPICS = ['About', 'Fees', 'Eligibility', 'Accreditations'];
// A page like the team's: every university's says nearly the same. Each part is long enough to be a section.
const pageText = (title, { fee = 'Rs 1,00,000' } = {}) => [`# ${title}`, ...TOPICS.map(topic => {
  const fact = { About: `${title} is taught online.`, Fees: `The total fee is ${fee}.`, Eligibility: 'Any graduate can apply.', Accreditations: 'It has a NAAC grade.' }[topic];
  return `## ${topic}\n\n${fact} ${`Students often read about ${topic.toLowerCase()} before they decide to apply. `.repeat(22).trim()}`;
})].join('\n\n');

let added = 0;
const addPage = (scope, course, title, { specialization, ...options } = {}) => {
  const id = `doc-${++added}`;
  google.addPage(id, { scope, course, title, parent: 'courses', text: pageText(title, options), ...(specialization ? { specialization, pageType: 'Specialization Page' } : {}) });
  return id;
};
const pageOf = async (fileId) => (await t.query('SELECT * FROM kb_pages WHERE drive_file_id = $1', [fileId])).rows[0];
const sectionsOf = async (fileId) => (await t.query(`
  SELECT s.position, s.heading, s.text, s.token_count FROM kb_sections s JOIN kb_pages p ON p.id = s.page_id WHERE p.drive_file_id = $1 ORDER BY s.position
`, [fileId])).rows;
const index = async () => { await syncDocumentList(); return indexDuePages(); };

// ---------------------------------------------------------------- cutting
test('a document is cut at its headings, short neighbours together', () => {
  const long = 'This sentence is about the fees of the program. '.repeat(64).trim(); // 768 tokens
  const sections = cutIntoSections(`Intro.\n\n# NMIMS Online MBA\n\n## Fees\n\n${long}\n\n### EMI\n\nYes, over 12 months.\n\n## Eligibility\n\nA degree with at least 50% marks.\n\n## Total fee: Rs 1,79,000\n\n## Exams\n\nOnline, at the end of each semester.`);
  assert.deepEqual(sections.map(s => [s.heading, s.text]), [
    ['NMIMS Online MBA > Fees', `Intro.\n\n## Fees\n${long}`],
    // A heading that is itself the fact isn't lost.
    ['NMIMS Online MBA > Fees > EMI | Eligibility | Total fee: Rs 1,79,000 | Exams',
      'Yes, over 12 months.\n\n## Eligibility\nA degree with at least 50% marks.\n\n## Total fee: Rs 1,79,000\n\n## Exams\nOnline, at the end of each semester.']
  ]);
  // A short end joins the section before it, and a short document is one section.
  assert.equal(cutIntoSections(`# Page\n\n${long.slice(0, 1600)}\n\n## Exams\n\nOnline.`).length, 1);
  assert.deepEqual(cutIntoSections('Only a line.'), [{ heading: '', text: 'Only a line.', tokenCount: 3 }]);
});

test('long parts are cut between paragraphs, rows or sentences, and nothing is lost', () => {
  const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} says that ${'the program is online and flexible '.repeat(20)}end${i}.`);
  const rows = Array.from({ length: 150 }, (_, i) => `| Program ${i} | Rs ${i},000 per semester |`);
  const run = `${'word '.repeat(1500)}finish`;
  const text = `# Page\n\n${paragraphs.join('\n\n')}\n\n## Fee table\n\n| Program | Fee |\n| :---- | :---- |\n${rows.join('\n')}\n\n## One long line\n\n${run}`;
  const sections = cutIntoSections(text);
  assert.ok(sections.length >= 6, `${sections.length} sections`);
  for (const s of sections) {
    assert.ok(tokensIn(s.text) <= 800, `${tokensIn(s.text)} tokens`);
    assert.equal(s.tokenCount, tokensIn(s.text));
  }
  assert.ok(sections.filter(s => s.tokenCount < 300).length <= 2);

  const all = sections.map(s => s.text).join('\n');
  for (const p of paragraphs) assert.ok(all.includes(p), p.slice(0, 20));
  for (const row of rows) assert.ok(all.includes(row), row);
  assert.equal(all.match(/\bword\b/g).length, 1500);
  // Every part of the table says what its columns are.
  for (const s of sections.filter(x => x.text.includes('per semester'))) assert.ok(s.text.includes('| Program | Fee |'));
});

// ---------------------------------------------------------------- embeddings
test('texts are sent in batches and come back in order, scaled to length 1', async () => {
  config.gemini.apiKey = 'test-gemini-key';
  const texts = Array.from({ length: 120 }, (_, i) => `text number ${i}`);
  const { embeddings, inputTokens } = await embedTexts(texts, { taskType: 'RETRIEVAL_DOCUMENT' });
  assert.deepEqual(gemini.requests.map(r => r.length), [50, 50, 20]);
  assert.deepEqual(gemini.requests[0][0], {
    model: 'models/gemini-embedding-001', content: { parts: [{ text: 'text number 0' }] }, taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: 1536
  });
  assert.equal(embeddings.length, 120);
  assert.ok(inputTokens > 0);
  for (const e of embeddings) assert.ok(Math.abs(Math.hypot(...e) - 1) < 1e-9);
  const raw = embeddingOf('text number 77');
  assert.ok(Math.abs(embeddings[77][raw.indexOf(1)] - 1 / Math.hypot(...raw)) < 1e-9);
});

test('Gemini being busy is waited out; a wrong key or an odd answer is reported', async () => {
  gemini.failures = [429];
  assert.equal((await embedTexts(['a'], { taskType: 'RETRIEVAL_QUERY' })).embeddings.length, 1);
  gemini.failures = [500, 503];
  await assert.rejects(embedTexts(['a'], { taskType: 'RETRIEVAL_QUERY' }), { kind: 'unavailable' });
  gemini.size = 768;
  await assert.rejects(embedTexts(['a'], { taskType: 'RETRIEVAL_QUERY' }), /isn't as expected: 1 embeddings of 768 numbers/);
  config.gemini.apiKey = 'wrong';
  await assert.rejects(embedTexts(['a'], { taskType: 'RETRIEVAL_QUERY' }), { kind: 'key' });
  config.gemini.apiKey = '';
  await assert.rejects(embedTexts(['a'], { taskType: 'RETRIEVAL_QUERY' }), /GEMINI_API_KEY is not set/);
});

// ---------------------------------------------------------------- indexing
test('a document becomes sections once, and is paid for again only when its text changes', async () => {
  const id = addPage('NMIMS', 'Online MBA', 'NMIMS Online MBA program');
  assert.deepEqual(await index(), { indexed: 1, unchanged: 0, failed: 0, stopped: null });
  const page = await pageOf(id);
  assert.deepEqual([page.status, page.error, page.attempts], ['indexed', null, 0]);
  assert.ok(page.indexed_at && page.content_hash);
  const sections = await sectionsOf(id);
  assert.deepEqual(sections.map(s => s.heading), TOPICS.map(topic => `NMIMS Online MBA program > ${topic}`));
  // The title goes along, so that the same words on two universities' pages don't mean the same.
  assert.ok(gemini.requests[0].every(r => r.content.parts[0].text.startsWith('NMIMS Online MBA program\n\n')));
  const { rows: usage } = await t.query('SELECT step, page_id, model, input_tokens FROM kb_usage');
  assert.deepEqual([usage.length, usage[0].step, usage[0].page_id, usage[0].model], [1, 'embed', page.id, 'gemini-embedding-001']);
  assert.ok(usage[0].input_tokens > 1000);

  assert.deepEqual(await index(), { indexed: 0, unchanged: 0, failed: 0, stopped: null });
  Object.assign(google.files.get(id), { modifiedTime: '2026-12-02T10:00:00.000Z' });
  assert.deepEqual(await index(), { indexed: 0, unchanged: 1, failed: 0, stopped: null });
  assert.equal(gemini.requests.length, 1);

  Object.assign(google.files.get(id), { modifiedTime: '2026-12-03T10:00:00.000Z', text: '# NMIMS Online MBA program\n\n## Fees\n\nThe total fee is Rs 2,00,000.' });
  assert.equal((await index()).indexed, 1);
  assert.deepEqual((await sectionsOf(id)).map(s => s.text), ['The total fee is Rs 2,00,000.']);
});

test('a document that fails says why, is tried again later and doesn\'t stop the others', async () => {
  const empty = addPage('NMIMS', 'Online BBA', 'NMIMS Online BBA program');
  google.files.get(empty).text = '';
  const good = addPage('NMIMS', 'Online MBA', 'NMIMS Online MBA program');
  assert.deepEqual(await index(), { indexed: 1, unchanged: 0, failed: 1, stopped: null });
  const page = await pageOf(empty);
  assert.deepEqual([page.status, page.error, page.attempts], ['failed', 'The doc is empty.', 1]);
  assert.ok(page.next_attempt_at > new Date(Date.now() + 9 * 60000).toISOString());
  assert.equal((await pageOf(good)).status, 'indexed');
  assert.deepEqual(await index(), { indexed: 0, unchanged: 0, failed: 0, stopped: null });
});

test('a login or key that isn\'t accepted stops the run, and no document is blamed for it', async () => {
  const ids = [addPage('NMIMS', 'Online MBA', 'NMIMS Online MBA program'), addPage('NMIMS', 'Online BBA', 'NMIMS Online BBA program')];
  await syncDocumentList();
  config.gemini.apiKey = 'wrong';
  let result = await indexDuePages();
  assert.match(result.stopped, /didn't accept the key/);
  config.gemini.apiKey = 'test-gemini-key';
  __setGoogleForTests({ token: async () => { throw new Error('no credentials'); }, retryDelays: [] });
  result = await indexDuePages();
  assert.match(result.stopped, /couldn't sign in to Google/);
  for (const id of ids) assert.deepEqual([(await pageOf(id)).status, (await pageOf(id)).attempts], ['pending', 0]);
});

test('while Gemini is down the run ends early, and the rest are still due', async () => {
  addPage('NMIMS', 'Online MBA', 'NMIMS Online MBA program');
  for (let i = 0; i < 9; i++) google.add(`blog-${i}`, { name: `Blog ${i}`, parent: 'blogs', text: `Blog number ${i}.` });
  await syncDocumentList();
  gemini.failures = new Array(100).fill(503);
  const result = await indexDuePages();
  assert.match(result.stopped, /Gemini is busy/);
  assert.ok(result.failed >= 3 && result.failed <= 5, `${result.failed} failed`);
  const { rows } = await t.query("SELECT count(*)::int AS n FROM kb_pages WHERE status = 'pending'");
  assert.equal(rows[0].n, 10 - result.failed);
});

test('the daily limit stops the reading, and carries on when there is money again', async () => {
  const id = addPage('NMIMS', 'Online MBA', 'NMIMS Online MBA program');
  await syncDocumentList();
  await t.query("INSERT INTO kb_usage (step, model, input_tokens) VALUES ('embed', 'gemini-embedding-001', 10000000)");
  await t.query("INSERT INTO kb_usage (step, model, batch, input_tokens) VALUES ('embed', 'gemini-embedding-001', true, 10000000)");
  config.limits.kbDailyBudgetUsd = 2;
  const { spentUsd, exceeded } = await kbBudgetStatus();
  assert.ok(Math.abs(spentUsd - 2.25) < 1e-9); // batch calls cost half
  assert.equal(exceeded, true);
  assert.match((await indexDuePages()).stopped, /spending limit for today \(\$2\.00\)/);
  assert.equal(gemini.requests.length, 0);
  assert.equal((await pageOf(id)).status, 'pending');
  config.limits.kbDailyBudgetUsd = 5;
  assert.equal((await indexDuePages()).indexed, 1);
});

// ---------------------------------------------------------------- searching
test('a question finds its own university\'s and program\'s section first', async () => {
  const pages = [
    ['NMIMS', 'Online MBA', 'NMIMS Online MBA program'],
    ['NMIMS', 'Online MBA', 'NMIMS Online MBA in Financial Management', { specialization: 'Financial Management' }],
    ['NMIMS', 'Online BBA', 'NMIMS Online BBA program'],
    ['Amity University', 'Online MBA', 'Amity University Online MBA program'],
    ['Amity University', 'Online BBA', 'Amity University Online BBA program'],
    ['Chandigarh University', 'Online MBA', 'Chandigarh University Online MBA program'],
    ['Chandigarh University', 'Distance MBA', 'Chandigarh University Distance MBA program'],
    ['Manipal University Jaipur', 'Online MBA', 'Manipal University Online MBA program'],
    ['Manipal University Jaipur', 'Online MCA', 'Manipal University Jaipur Online MCA program'],
    ['Lovely Professional University', 'Online MBA', 'LPU Online MBA program'],
    ['UPES', 'Online MBA', 'UPES Online MBA program'],
    ['Symbiosis Centre for Distance Learning (SCDL)', 'Distance MBA', 'Symbiosis Centre for Distance Learning MBA program'],
    ['Symbiosis', 'Online MBA', 'Symbiosis Online MBA program']
  ];
  for (const page of pages) addPage(...page);
  assert.equal((await index()).indexed, pages.length);
  assert.equal((await t.query('SELECT count(*)::int AS n FROM kb_pages WHERE label_problem IS NOT NULL')).rows[0].n, 0);

  const questions = [
    ['NMIMS online MBA fees', 'NMIMS Online MBA program', 'Fees'],
    ['What is the fee for NMIMS\'s MBA in Financial Management?', 'NMIMS Online MBA in Financial Management', 'Fees'],
    ['NMIMS BBA eligibility', 'NMIMS Online BBA program', 'Eligibility'],
    ['amity online mba fees', 'Amity University Online MBA program', 'Fees'],
    ['Amity BBA fee', 'Amity University Online BBA program', 'Fees'],
    ['Chandigarh University distance MBA fees', 'Chandigarh University Distance MBA program', 'Fees'],
    ['Chandigarh University online MBA eligibility', 'Chandigarh University Online MBA program', 'Eligibility'],
    ['Manipal University Jaipur MCA fees', 'Manipal University Jaipur Online MCA program', 'Fees'],
    ['MUJ online MBA eligibility', 'Manipal University Online MBA program', 'Eligibility'],
    ['LPU MBA fees', 'LPU Online MBA program', 'Fees'],
    ['Lovely Professional University online MBA accreditation', 'LPU Online MBA program', 'Accreditations'],
    ['UPES online MBA fees', 'UPES Online MBA program', 'Fees'],
    ['SCDL distance MBA fees', 'Symbiosis Centre for Distance Learning MBA program', 'Fees'],
    ['Symbiosis online MBA fees', 'Symbiosis Online MBA program', 'Fees']
  ];
  for (const [question, title, topic] of questions) {
    const { sections } = await searchKnowledgeBase(question);
    assert.equal(sections[0]?.title, title, question);
    assert.equal(sections[0].heading, `${title} > ${topic}`, question);
    assert.equal(new Set(sections.map(s => s.universityId)).size, 1, `${question}: another university's pages`);
  }
  assert.equal(gemini.requests.at(-1)[0].taskType, 'RETRIEVAL_QUERY');

  // Two universities: both.
  const both = await searchKnowledgeBase('NMIMS vs Amity online MBA fees', { limit: 2 });
  assert.deepEqual(both.sections.map(s => s.heading).sort(), ['Amity University Online MBA program > Fees', 'NMIMS Online MBA program > Fees']);
  // One the knowledge base has nothing about: nothing, not another university's fees.
  const none = await searchKnowledgeBase('Sharda University online MBA fees');
  assert.deepEqual([none.universityIds.length, none.sections], [1, []]);
  // No university: any of them.
  const any = await searchKnowledgeBase('Which online MBA has the lowest fees?', { limit: 5 });
  assert.equal(any.sections.length, 5);
  assert.ok(any.sections.every(s => s.heading.endsWith('Fees')));
  assert.deepEqual(await searchKnowledgeBase('  '), { universityIds: [], sections: [] });
  // Words that mean nothing to a word search still work.
  assert.equal((await searchKnowledgeBase('what is the', { limit: 3 })).sections.length, 3);

  // The embeddings stay in the database: three alone would be over 40 KB.
  t.resetStats();
  await searchKnowledgeBase('NMIMS online MBA fees', { limit: 3 });
  assert.ok(t.stats.bytes < 12000, `${t.stats.bytes} bytes`);
});

test('a page that is gone isn\'t found; one that failed to update still is', async () => {
  const id = addPage('NMIMS', 'Online MBA', 'NMIMS Online MBA program');
  await index();
  Object.assign(google.files.get(id), { modifiedTime: '2026-12-02T10:00:00.000Z', text: '' });
  assert.equal((await index()).failed, 1);
  assert.equal((await searchKnowledgeBase('NMIMS online MBA fees')).sections.length, 4);
  await t.query("UPDATE kb_pages SET status = 'removed'");
  assert.deepEqual((await searchKnowledgeBase('NMIMS online MBA fees')).sections, []);
});
