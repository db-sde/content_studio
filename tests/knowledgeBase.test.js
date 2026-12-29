// The knowledge base (blog automation, phase 3): its tables (migration 022).
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, TEST_UNIVERSITY } from './helpers/testApp.js';

let t, admin;
before(async () => {
  t = await startTestApp();
  admin = await t.createUser('Kb Admin', 'admin');
});
after(async () => { await t.close(); });
beforeEach(async () => { await t.query('DELETE FROM kb_pages'); });

const DIMENSIONS = 1536;
// An embedding pointing along the given axes: { 0: 1 } and { 0: 1, 1: 0.2 } mean nearly the same thing.
const embedding = (axes, size = DIMENSIONS) => `[${Array.from({ length: size }, (_, i) => axes[i] || 0).join(',')}]`;

async function addPage({ driveFileId = null, draftId = null, pageType = 'course', title = 'Test page', universityId = TEST_UNIVERSITY.id } = {}) {
  const { rows } = await t.query(`
    INSERT INTO kb_pages (source, drive_file_id, draft_id, page_type, title, university_id)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING id
  `, [draftId ? 'studio' : 'drive', driveFileId, draftId, pageType, title, universityId]);
  return rows[0].id;
}

async function addSection(pageId, position, { heading = '', text = 'Some text', axes = { 0: 1 } } = {}) {
  await t.query('INSERT INTO kb_sections (page_id, position, heading, text, token_count, embedding) VALUES ($1, $2, $3, $4, $5, $6)',
    [pageId, position, heading, text, 3, embedding(axes)]);
}

const addFact = (pageId, { type = 'fee', value = 'Rs 1,79,000', normalized = '179000', period = 'total', year = null } = {}) => t.query(`
  INSERT INTO kb_facts (source_page_id, university_id, fact_type, value, normalized_value, unit_or_period, year)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
`, [pageId, TEST_UNIVERSITY.id, type, value, normalized, period, year]);

const count = async (table) => (await t.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

test('a page comes from one Drive document or one draft, and each only once', async () => {
  await addPage({ driveFileId: 'doc-1' });
  await assert.rejects(addPage({ driveFileId: 'doc-1' }), 'the same document twice');
  await assert.rejects(addPage({}), 'neither a document nor a draft');
  await assert.rejects(t.query("INSERT INTO kb_pages (source, drive_file_id, page_type, title) VALUES ('studio', 'doc-2', 'course', 'x')"), 'a draft page with a Drive id');
});

test('a page marked live must have its address, or a blog would link to nothing', async () => {
  const id = await addPage({ driveFileId: 'doc-1' });
  await assert.rejects(t.query("UPDATE kb_pages SET wp_status = 'live' WHERE id = $1", [id]));
  await t.query("UPDATE kb_pages SET wp_status = 'live', wp_url = 'https://example.test/a/' WHERE id = $1", [id]);
});

test('deleting a draft still works, and takes its page, sections and facts with it', async () => {
  await t.query("INSERT INTO drafts (id, page_type, form_data_json, created_by_user_id) VALUES ('kb_draft', 'university', '{}', $1)", [admin.id]);
  const id = await addPage({ draftId: 'kb_draft', pageType: 'university' });
  await addSection(id, 0);
  await addFact(id);
  await t.query("DELETE FROM drafts WHERE id = 'kb_draft'");
  assert.deepEqual([await count('kb_pages'), await count('kb_sections'), await count('kb_facts')], [0, 0, 0]);
});

test('sections come back closest in meaning first', async () => {
  const id = await addPage({ driveFileId: 'doc-1' });
  await addSection(id, 0, { heading: 'Placements', axes: { 5: 1 } });
  await addSection(id, 1, { heading: 'Fees', axes: { 0: 1 } });
  await addSection(id, 2, { heading: 'Payment plans', axes: { 0: 1, 1: 0.5 } });
  const { rows } = await t.query('SELECT heading FROM kb_sections ORDER BY embedding <=> $1 LIMIT 3', [embedding({ 0: 1 })]);
  assert.deepEqual(rows.map(r => r.heading), ['Fees', 'Payment plans', 'Placements']);
});

test('an embedding of another size is refused (it could never be compared with the rest)', async () => {
  const id = await addPage({ driveFileId: 'doc-1' });
  await assert.rejects(t.query("INSERT INTO kb_sections (page_id, position, text, token_count, embedding) VALUES ($1, 0, 'x', 1, $2)", [id, embedding({ 0: 1 }, 768)]));
});

test('sections are found by their words, a word in the heading counting more', async () => {
  const id = await addPage({ driveFileId: 'doc-1' });
  await addSection(id, 0, { heading: 'About', text: 'The university has a NAAC grade.' });
  await addSection(id, 1, { heading: 'NAAC grade', text: 'It was graded A++.' });
  await addSection(id, 2, { heading: 'Fees', text: 'The fee can be paid in parts.' });
  const { rows } = await t.query(`
    SELECT heading FROM kb_sections, websearch_to_tsquery('english', $1) AS q
    WHERE search_words @@ q ORDER BY ts_rank(search_words, q) DESC
  `, ['naac grades']);
  assert.deepEqual(rows.map(r => r.heading), ['NAAC grade', 'About']);
});

test('one page states a fact once; another period, year or value is another fact', async () => {
  const id = await addPage({ driveFileId: 'doc-1' });
  await addFact(id);
  await assert.rejects(addFact(id, { value: '₹1.79 lakh' }), 'the same fee written another way');
  await addFact(id, { period: 'semester', value: 'Rs 44,750', normalized: '44750' });
  await addFact(id, { value: 'Rs 1,99,000', normalized: '199000' });
  await addFact(id, { type: 'nirf', value: '#58', normalized: '58', period: '', year: 2024 });
  await addFact(id, { type: 'nirf', value: '#58', normalized: '58', period: '', year: 2025 });
  await assert.rejects(addFact(id, { type: 'nirf', value: '58', normalized: '58', period: '', year: 2025 }));
  assert.equal(await count('kb_facts'), 5);

  // Two pages may say different things: that's the conflict the Admin is shown.
  const other = await addPage({ driveFileId: 'doc-2' });
  await addFact(other, { value: 'Rs 1,99,000', normalized: '199000' });
});

test('what was spent stays on record when a page goes', async () => {
  const id = await addPage({ driveFileId: 'doc-1' });
  await t.query("INSERT INTO kb_usage (step, page_id, model, input_tokens) VALUES ('embed', $1, 'gemini-embedding-001', 100)", [id]);
  await t.query('DELETE FROM kb_pages WHERE id = $1', [id]);
  const { rows } = await t.query('SELECT page_id, input_tokens FROM kb_usage');
  assert.deepEqual(rows, [{ page_id: null, input_tokens: 100 }]);
});

test('there is exactly one row of sync state', async () => {
  assert.equal(await count('kb_state'), 1);
  await assert.rejects(t.query('INSERT INTO kb_state (id) VALUES (2)'));
});
