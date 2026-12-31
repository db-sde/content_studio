// The knowledge base keeping itself up to date (blog automation, phase 3): changes in Google Drive, pages made
// in Content Studio, which pages are live, and the Admin's screen. Google, Gemini, Claude and WordPress are
// stand-ins on this machine.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startTestApp } from './helpers/testApp.js';
import { startGoogle } from './helpers/googleStub.js';
import { startGemini } from './helpers/geminiStub.js';
import { config } from '../server/config.js';
import { __setGoogleForTests } from '../server/integrations/googleDrive.js';
import { __clearWordPressCachesForTests } from '../server/integrations/wordpressClient.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';
import { listUniversities } from '../server/repositories/universitiesRepo.js';
import { isoAfter } from '../server/utils/time.js';
import { runSyncJob } from '../server/kb/job.js';
import { readPublishedBlog, startKnowledgeBaseLoop, syncKnowledgeBase } from '../server/kb/sync.js';
import { saveSyncWish } from '../server/repositories/kbRepo.js';
import { draftToMarkdown } from '../server/kb/studioPages.js';
import { schemas } from '../src/config/schemas.js';

const HOUR = 60 * 60 * 1000;
const FEE_TEXT = 'The total program fee is Rs 1,79,000.';

// Finds the fee in every page that has it.
const claude = { batch: [], error: null };
const batches = {
  async create({ requests }) {
    if (claude.error) throw claude.error;
    claude.batch = requests;
    return { id: 'batch-1', processing_status: 'in_progress' };
  },
  async retrieve(id) { return { id, processing_status: 'ended', results_url: `https://claude.test/${id}` }; },
  async results() {
    const lines = claude.batch.map(({ custom_id: id, params }) => {
      const facts = params.messages[0].content.includes(FEE_TEXT) ? [{ type: 'fee', program: 1, quote: FEE_TEXT, value: 'Rs 1,79,000', unit: 'total', year: null }] : [];
      const text = JSON.stringify({ facts, summary: 'A page.', primary_keyword: 'online mba', secondary_keywords: [] });
      return { custom_id: id, result: { type: 'succeeded', message: { content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } } } };
    });
    return (async function* stream() { yield* lines; })();
  }
};

async function startWordPress() {
  const wordpress = { posts: [], down: false };
  const app = express();
  app.use(express.json());
  app.use((req, res) => {
    if (wordpress.down) return res.status(500).json({ code: 'internal_server_error', message: 'Down' });
    const [, type, id] = /^\/wp-json\/wp\/v2\/([a-z-]+)(?:\/(\d+))?$/.exec(req.path) || [];
    if (req.method === 'OPTIONS') return res.json({ schema: { properties: { acf: { properties: {} } } } });
    if (req.method === 'GET') {
      if (Number(req.query.page) > 1) return res.status(400).json({ code: 'rest_post_invalid_page_number', message: 'No such page' });
      if (id) return res.json({ content: { raw: wordpress.posts[Number(id) - 1].content } });
      const wanted = req.query.include?.split(',').map(Number);
      return res.json(wordpress.posts.filter(p => p.type === type && p.status === req.query.status && (!wanted || wanted.includes(p.id)))
        .map(p => ({ id: p.id, title: { rendered: p.title }, link: p.link, modified_gmt: '2026-12-01T10:00:00', ...(/\bexcerpt\b/.test(req.query._fields) ? { excerpt: { rendered: p.excerpt } } : {}) })));
    }
    if (req.method === 'POST') {
      const post = { id: wordpress.posts.length + 1, type, status: req.body.status, title: req.body.title, link: `https://site.test/${type}/${wordpress.posts.length + 1}/` };
      wordpress.posts.push(post);
      return res.status(201).json(post);
    }
    const post = wordpress.posts[Number(id) - 1];
    Object.assign(post, { status: req.body.status, title: req.body.title });
    return res.json({ id: post.id, status: post.status, link: post.link });
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  Object.assign(config.wordpress, { siteUrl: `http://127.0.0.1:${server.address().port}`, appUser: 'editor', appPassword: 'abcd efgh ijkl mnop qrst uvwx' });
  __clearWordPressCachesForTests();
  wordpress.add = (type, title, link, excerpt = '') => wordpress.posts.push({ id: wordpress.posts.length + 1, type, status: 'publish', title, link, excerpt });
  wordpress.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return wordpress;
}

let t, google, gemini, wordpress, admin, senior, universities;
before(async () => {
  t = await startTestApp();
  google = await startGoogle();
  gemini = await startGemini();
  wordpress = await startWordPress();
  setAnthropicClient({ messages: { batches } });
  admin = await t.createUser('Sync Admin', 'admin');
  senior = await t.createUser('Sync Senior', 'senior');
  universities = await listUniversities();
});
after(async () => {
  setAnthropicClient(null);
  for (const standIn of [wordpress, gemini, google, t]) await standIn.close();
});

beforeEach(async () => {
  await t.query('DELETE FROM kb_pages');
  await t.query('DELETE FROM drafts');
  await t.query(`
    UPDATE kb_state SET drive_page_token = NULL, last_synced_at = NULL, last_full_check_at = NULL, last_error = NULL, list_problems = NULL, map_hash = NULL,
      locked_by = NULL, locked_until = NULL, facts_batch_id = NULL, full_sync_asked_at = NULL, published_draft_ids = '{}', facts_one_page_first = false
  `);
  google.reset();
  config.knowledgeBase.syncedByJob = false;
  gemini.requests = [];
  Object.assign(claude, { batch: [], error: null });
  Object.assign(wordpress, { posts: [], down: false });
  addCourse('nmims-mba', 'Online MBA', 'NMIMS Online MBA program', `# NMIMS Online MBA\n\n${FEE_TEXT}`);
  addCourse('nmims-bba', 'Online BBA', 'NMIMS Online BBA program', '# NMIMS Online BBA\n\nThree years of study.');
});

const addCourse = (id, course, title, text) => google.addPage(id, { scope: 'NMIMS', course, title, parent: 'courses', text });
const OK = { busy: false, problem: null };
// As when an Admin asks for a sync.
const fullSync = async () => { await saveSyncWish({ full: true }); return syncKnowledgeBase(); };
const state = async () => (await t.query('SELECT * FROM kb_state')).rows[0];
const pages = async () => (await t.query('SELECT * FROM kb_pages ORDER BY id')).rows;
const pageCalled = async (title) => (await pages()).find(p => p.title === title);
const textOf = async (page) => (await t.query('SELECT text FROM kb_sections WHERE page_id = $1 ORDER BY position', [page.id])).rows.map(r => r.text).join('\n');
// The documents read since the last time this was asked.
const docsRead = () => {
  const ids = google.calls.map(path => /^\/drive\/files\/(.+)\/export$/.exec(path)?.[1]).filter(Boolean);
  google.calls = [];
  return ids.sort();
};

// The drafts' routes take only ids made the way the app makes them.
const AMITY_ID = 'draft_1766900000001';
const universityCalled = (name) => universities.find(u => u.shortName === name);
async function addDraft(id, pageType, form, { status = 'approved', url = null, file = null, updatedAt = '2026-12-01T10:00:00Z' } = {}) {
  await t.query(`
    INSERT INTO drafts (id, page_type, form_data_json, status, created_by_user_id, wordpress_url, source_filename, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  `, [id, pageType, JSON.stringify(form), status, admin.id, url, file, updatedAt]);
}
const amity = (about = '<p>Amity is a university in Noida.</p>') => ({ university_id: universityCalled('Amity University Online').id, university_name: 'Amity University Online', about_content: about });

// ---------------------------------------------------------------- Google Drive
test('an edited document is read again at the next check, and only that one', async () => {
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.deepEqual(docsRead(), ['nmims-bba', 'nmims-mba']);

  google.edit('nmims-mba', { text: '# NMIMS Online MBA\n\nThe fee went up to Rs 1,99,000.' });
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.deepEqual(docsRead(), ['nmims-mba']);
  assert.match(await textOf(await pageCalled('NMIMS Online MBA program')), /1,99,000/);

  // A new document and a deleted one.
  addCourse('nmims-bcom', 'Online B.Com', 'NMIMS Online B.Com program', '# NMIMS Online B.Com\n\nFor Class 12 students.');
  google.files.delete('nmims-bba');
  google.sheet = google.sheet.filter(row => row.at(-1) !== 'nmims-bba');
  google.changes.push('nmims-bcom', 'nmims-bba');
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.deepEqual(docsRead(), ['nmims-bcom']);
  assert.equal((await pageCalled('NMIMS Online BBA program')).status, 'removed');
});

test('when nothing changed, Drive is asked one question', async () => {
  await syncKnowledgeBase();
  google.calls = [];
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.deepEqual(google.calls, ['/drive/changes']);
});

test('a change to the content sheet matters only when its list of documents changed', async () => {
  await syncKnowledgeBase();
  google.calls = [];
  google.changes.push('sheet-1'); // a blog's row, in another tab
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.deepEqual(google.calls, ['/drive/changes', "/sheets/spreadsheets/sheet-1/values/'University%20Course%20Map'!A%3AZ"]);
  assert.equal((await state()).drive_page_token, '1');

  addCourse('nmims-bcom', 'Online B.Com', 'NMIMS Online B.Com program', '# NMIMS Online B.Com\n\nFor Class 12 students.');
  google.changes.push('sheet-1');
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.equal((await pageCalled('NMIMS Online B.Com program')).status, 'indexed');
  google.calls = [];
  google.changes.push('sheet-1');
  await syncKnowledgeBase();
  assert.equal(google.calls.length, 2, 'the new list is the one to compare with');
});

test('a long list of changes is read to its end', async () => {
  await syncKnowledgeBase();
  google.pageSize = 2;
  google.changes.push('a', 'b', 'c', 'd', 'e');
  google.calls = [];
  await syncKnowledgeBase();
  assert.equal(google.calls.filter(path => path === '/drive/changes').length, 3);
  assert.equal((await state()).drive_page_token, '5');
});

test('once a day everything is compared, in case Drive left a change out', async () => {
  await syncKnowledgeBase();
  google.edit('nmims-mba', { text: '# NMIMS Online MBA\n\nNew text.' }, { noticed: false });
  docsRead();
  await syncKnowledgeBase();
  assert.deepEqual(docsRead(), []);

  await t.query('UPDATE kb_state SET last_full_check_at = $1', [isoAfter(-25 * HOUR)]);
  await syncKnowledgeBase();
  assert.deepEqual(docsRead(), ['nmims-mba']);
  assert.ok((await state()).last_full_check_at > isoAfter(-HOUR));
});

test('when Drive no longer takes the token, the documents are compared', async () => {
  await syncKnowledgeBase();
  google.edit('nmims-mba', { text: '# NMIMS Online MBA\n\nNew text.' }, { noticed: false });
  docsRead();
  google.failures = [{ status: 400, reason: 'invalid' }];
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.deepEqual(docsRead(), ['nmims-mba']);
});

// ---------------------------------------------------------------- when something goes wrong
test('a part that goes wrong doesn\'t stop the others, and says so', async () => {
  await addDraft(AMITY_ID, 'university', amity());
  __setGoogleForTests({ token: async () => null, retryDelays: [] });
  wordpress.down = true;
  claude.error = Object.assign(new Error('Overloaded'), { status: 529 });
  const { problem } = await syncKnowledgeBase();
  assert.equal(problem, 'Content Studio couldn\'t sign in to Google (no token came back). WordPress didn\'t say which pages are live. '
    + 'It\'s asked again at the next sync. Claude couldn\'t be asked for the facts: Overloaded');
  assert.equal((await pageCalled('Amity University Online')).status, 'indexed');
  const after = await state();
  assert.deepEqual([after.last_error, after.last_synced_at, after.last_full_check_at, after.locked_by], [problem, null, null, null]);

  // The next run makes up for it.
  google.reset();
  addCourse('nmims-mba', 'Online MBA', 'NMIMS Online MBA program', FEE_TEXT);
  wordpress.down = false;
  claude.error = null;
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.equal((await pageCalled('NMIMS Online MBA program')).status, 'indexed');
  assert.equal((await state()).last_error, null);
});

test('a document that can\'t be read waits its turn, unless the Admin asks for a sync', async () => {
  google.files.get('nmims-mba').text = '';
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.equal((await pageCalled('NMIMS Online MBA program')).error, 'The doc is empty.');
  assert.equal((await pageCalled('NMIMS Online BBA program')).status, 'indexed');

  docsRead();
  google.files.get('nmims-mba').text = FEE_TEXT;
  await syncKnowledgeBase();
  assert.deepEqual(docsRead(), []);
  await fullSync();
  assert.deepEqual(docsRead(), ['nmims-mba']);
  assert.equal((await pageCalled('NMIMS Online MBA program')).status, 'indexed');
});

test('only one server syncs at a time, and one that was stopped halfway doesn\'t block it for long', async () => {
  await t.query('UPDATE kb_state SET locked_by = $1, locked_until = $2', ['another server', isoAfter(60000)]);
  assert.deepEqual(await fullSync(), { busy: true, problem: null });
  assert.deepEqual(google.calls, []);
  assert.ok((await state()).full_sync_asked_at, 'what was asked for is still to be done');
  await t.query('UPDATE kb_state SET locked_until = $1', [isoAfter(-1000)]);
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.equal((await state()).locked_by, null);
});

test('asked for during a sync, it runs once more afterwards', async () => {
  await Promise.all([syncKnowledgeBase(), syncKnowledgeBase(), syncKnowledgeBase()]);
  assert.equal(google.calls.filter(path => path === '/drive/changes/startPageToken').length, 1);
  assert.equal(google.calls.filter(path => path === '/drive/changes').length, 1);
});

// ---------------------------------------------------------------- pages made in Content Studio
test('a draft\'s text keeps its headings, lists and tables, and leaves out what isn\'t on the page', () => {
  const text = draftToMarkdown({
    university_name: 'NMIMS Online', hero_description: 'Study online.', hero_image: 'https://images.test/a.jpg', naac_grade: 'A++',
    about_heading: 'About NMIMS', about_additional_notes: 'Only for the AI', seo_title: 'Only for Google',
    about_content: '<p>Founded in 1981 &ndash; in Mumbai.</p><ul><li>First</li><li><p>Second</p></li></ul><table><tr><th>Program</th><th>Fee</th></tr><tr><td>MBA</td><td>Rs 1,79,000</td></tr></table>',
    facts: [{ fact_title: 'Established', fact_description: '1981' }, { fact_title: '', fact_description: '' }]
  }, schemas.university);
  assert.equal(text, [
    '## Basic Info', 'University Name: NMIMS Online', 'Study online.', 'NAAC Grade: A++',
    '## About NMIMS', 'Founded in 1981 – in Mumbai.', '- First\n- Second', '| Program | Fee |\n| --- | --- |\n| MBA | Rs 1,79,000 |',
    '## Facts', '| Fact Title | Fact Description |\n| --- | --- |\n| Established | 1981 |'
  ].join('\n\n'));
});

test('approved pages without a document in Drive are taken from Content Studio', async () => {
  const nmims = { university_id: universityCalled('NMIMS Online').id, university_name: 'NMIMS Online' };
  await addDraft(AMITY_ID, 'university', amity());
  await addDraft('unfinished', 'university', { ...nmims, about_content: '<p>Not ready.</p>' }, { status: 'admin_review' });
  await addDraft('in-drive', 'course', { ...nmims, program_name: 'Online MBA', about_content: '<p>Also a document.</p>' });
  await addDraft('a-blog', 'blog', { seo_title: 'A blog', complete_page_summary: '<ul><li>Short</li></ul>' });
  await syncKnowledgeBase();
  const studio = async () => (await pages()).filter(p => p.source === 'studio').map(p => [p.draft_id, p.status]);
  assert.deepEqual(await studio(), [[AMITY_ID, 'indexed']]);
  const page = await pageCalled('Amity University Online');
  assert.equal(page.university_id, universityCalled('Amity University Online').id);
  assert.match(await textOf(page), /Amity is a university in Noida/);

  // Sent back before it ever went live, it's no longer a finished page.
  await t.query("UPDATE drafts SET status = 'senior_review' WHERE id = $1", [AMITY_ID]);
  await fullSync();
  assert.deepEqual(await studio(), [[AMITY_ID, 'removed']]);
});

test('a document that can\'t be opened doesn\'t hide the approved page, until it can be', async () => {
  google.locked.add('nmims-mba');
  google.files.get('nmims-mba').parent = 'somewhere else';
  await addDraft('mba', 'course', { university_id: universityCalled('NMIMS Online').id, university_name: 'NMIMS Online', program_name: 'Online MBA' });
  const mba = async () => (await pages()).filter(p => [p.drive_file_id, p.draft_id].some(id => ['nmims-mba', 'mba'].includes(id))).map(p => [p.source, p.status]).sort();
  await syncKnowledgeBase();
  assert.deepEqual(await mba(), [['drive', 'failed'], ['studio', 'indexed']]);

  google.locked.clear();
  await fullSync();
  assert.deepEqual(await mba(), [['drive', 'indexed'], ['studio', 'removed']]);
});

test('a live page that\'s being edited again keeps its old text until it\'s approved', async () => {
  await addDraft(AMITY_ID, 'university', amity(), { url: 'https://site.test/university/1/' });
  await syncKnowledgeBase();
  const edit = (status, about, updatedAt) => t.query("UPDATE drafts SET status = $1, form_data_json = $2, updated_at = $3 WHERE id = $4", [status, JSON.stringify(amity(about)), updatedAt, AMITY_ID]);
  const text = async () => textOf(await pageCalled('Amity University Online'));

  await edit('senior_review', '<p>Half a sentence</p>', '2026-12-02T10:00:00Z');
  await fullSync();
  assert.match(await text(), /in Noida/);
  await edit('approved', '<p>Amity has 12 campuses.</p>', '2026-12-03T10:00:00Z');
  await fullSync();
  assert.match(await text(), /12 campuses/);
});

// ---------------------------------------------------------------- live pages
test('WordPress says which pages are live, whoever published them', async () => {
  google.add('blog-1', { name: 'Is an Online MBA Worth It? – 2026', parent: 'blogs', text: 'Yes.' });
  google.add('blog-2', { name: 'Upload me', parent: 'blogs', text: 'Published from here, under another title.' });
  await addDraft('blog', 'blog', { seo_title: 'Something Else' }, { url: 'https://site.test/something-else/', file: 'Upload me.docx' });
  wordpress.add('course', 'NMIMS Online MBA', 'https://site.test/nmims-mba/');
  wordpress.add('course', 'Manipal University Jaipur Online MBA', 'https://site.test/manipal-mba/');
  wordpress.add('posts', 'Is an Online MBA Worth It? &#8211; 2026', 'https://site.test/worth-it/');
  wordpress.add('posts', 'Something Else', 'https://site.test/something-else/');
  const live = async () => Object.fromEntries((await pages()).filter(p => p.wp_status === 'live').map(p => [p.drive_file_id, p.wp_url]));
  await syncKnowledgeBase();
  assert.deepEqual(await live(), {
    'nmims-mba': 'https://site.test/nmims-mba/', 'blog-1': 'https://site.test/worth-it/', 'blog-2': 'https://site.test/something-else/'
  });

  // WordPress being down isn't proof that a page is gone; not being in its list is.
  wordpress.down = true;
  await fullSync();
  assert.equal(Object.keys(await live()).length, 3);
  wordpress.down = false;
  wordpress.posts = wordpress.posts.filter(p => p.type !== 'posts');
  await fullSync();
  assert.deepEqual(await live(), { 'nmims-mba': 'https://site.test/nmims-mba/' });
});

test('a category page is found under its short name on the website, once it has a text there', async () => {
  const category = (id, course, title) => google.addPage(id, { scope: 'Not University-Specific', course, specialization: 'Not applicable (category page)', pageType: 'Category Page', title, parent: 'courses', text: `All about the ${course}.` });
  category('mba', 'Online MBA', 'Copy of Dedicated Online MBA Page');
  category('mca', 'Online MCA', 'Dedicated Online MCA Page');
  wordpress.add('category-page', 'Online MBA', 'https://site.test/online-mba/', '<p>Everything you need to know &hellip;</p>\n');
  wordpress.add('category-page', 'Online MCA', 'https://site.test/online-mca/', '\n');
  const live = async () => Object.fromEntries((await pages()).filter(p => p.wp_status === 'live').map(p => [p.drive_file_id, p.wp_url]));
  await syncKnowledgeBase();
  assert.deepEqual(await live(), { mba: 'https://site.test/online-mba/' });

  wordpress.posts.at(-1).excerpt = '<p>What is an online MCA?</p>';
  await fullSync();
  assert.deepEqual(await live(), { mba: 'https://site.test/online-mba/', mca: 'https://site.test/online-mca/' });
});

test('a page is taken in as soon as it\'s published', async () => {
  await syncKnowledgeBase();
  google.calls = [];
  await addDraft(AMITY_ID, 'university', amity());
  const { status, body } = await t.api(admin, 'POST', `/api/drafts/${AMITY_ID}/publish-to-wordpress`);
  assert.equal(status, 200, JSON.stringify(body));
  await syncKnowledgeBase(); // the one that publishing started, and one more
  const page = await pageCalled('Amity University Online');
  assert.deepEqual([page.source, page.status, page.wp_status, page.wp_url], ['studio', 'indexed', 'live', body.draft.wordpress_url]);
  assert.ok(google.calls.every(path => path === '/drive/changes'), 'the documents weren\'t compared for it');
});

// More about it is in blogWordpress.test.js.
test('a blog is taken in as soon as it\'s published, by whoever does the syncs', async (ctx) => {
  await syncKnowledgeBase();
  Object.assign(config.blogs.wordpress, { siteUrl: config.wordpress.siteUrl, appUser: 'blogs', appPassword: 'x' });
  ctx.after(async () => {
    Object.assign(config.blogs.wordpress, { siteUrl: '', appUser: '', appPassword: '' });
    await t.query('DELETE FROM blogs');
  });
  const publishBlog = async (title) => {
    wordpress.add('posts', title, 'https://degreebaba.com/blog/a/');
    const post = Object.assign(wordpress.posts.at(-1), { content: `<p>All about ${title}.</p>` });
    const { rows: [blog] } = await t.query("INSERT INTO blogs (topic, stage, created_by_user_id, updated_by_user_id) VALUES ($1, 'published', $2, $2) RETURNING id", [title, admin.id]);
    await t.query("INSERT INTO blog_wordpress (blog_id, site, post_id, post_status) VALUES ($1, $2, $3, 'publish')", [blog.id, config.wordpress.siteUrl, post.id]);
    google.calls = [];
    readPublishedBlog();
  };
  await publishBlog('Online exams');
  await syncKnowledgeBase(); // the one that publishing started, and one more
  const page = await pageCalled('Online exams');
  assert.deepEqual([page.source, page.page_type, page.status, page.wp_url, await textOf(page)], ['blog', 'blog', 'indexed', 'https://degreebaba.com/blog/a/', 'All about Online exams.']);
  assert.ok(google.calls.every(path => path === '/drive/changes'), 'the documents weren\'t compared for it');
  await fullSync();
  assert.equal((await pageCalled('Online exams')).wp_status, 'live', 'the pages\' own list says nothing about it');

  config.knowledgeBase.syncedByJob = true;
  await publishBlog('Study hours');
  assert.deepEqual([google.calls, await pageCalled('Study hours')], [[], undefined]);
  assert.equal(await runSyncJob(), 'Synced.');
  assert.equal((await pageCalled('Study hours')).status, 'indexed');

  config.blogs.wordpress.siteUrl = 'http://127.0.0.1:9';
  await t.query("DELETE FROM kb_pages WHERE source = 'blog'");
  await t.query('UPDATE blog_wordpress SET site = $1', [config.blogs.wordpress.siteUrl]);
  assert.match(await runSyncJob(), /^Synced, with a problem: WordPress didn't say which blogs are live\. WordPress can't be reached\. It's asked again at the next sync\.$/);
});

// ---------------------------------------------------------------- the job at Google
const overview = async () => (await t.api(admin, 'GET', '/api/knowledge-base')).body;

test('when a job does the syncs, the app never asks Google anything: it leaves word for the job', async () => {
  config.knowledgeBase.syncedByJob = true;
  assert.equal(startKnowledgeBaseLoop(), false);
  assert.equal(await runSyncJob(), 'Synced.');

  // A page is published: the next run takes it in, without comparing the documents.
  google.calls = [];
  await addDraft(AMITY_ID, 'university', amity());
  const { status, body } = await t.api(admin, 'POST', `/api/drafts/${AMITY_ID}/publish-to-wordpress`);
  assert.equal(status, 200, JSON.stringify(body));
  await saveSyncWish({ draftId: AMITY_ID }); // published twice, it's still one page
  assert.deepEqual([google.calls, (await state()).published_draft_ids, (await overview()).asked], [[], [AMITY_ID], false]);
  assert.equal(await runSyncJob(), 'Synced.');
  assert.deepEqual(google.calls, ['/drive/changes']);
  const page = await pageCalled('Amity University Online');
  assert.deepEqual([page.status, page.wp_url], ['indexed', body.draft.wordpress_url]);

  // "Sync now": the next run compares everything.
  google.edit('nmims-mba', { text: '# NMIMS Online MBA\n\nNew text.' }, { noticed: false });
  google.calls = [];
  const answer = await t.api(admin, 'POST', '/api/knowledge-base/sync', {});
  assert.deepEqual([answer.status, answer.body.syncing, answer.body.asked, google.calls], [202, false, true, []]);
  assert.equal(await runSyncJob(), 'Synced.');
  assert.deepEqual(docsRead(), ['nmims-mba']);
  assert.equal((await overview()).asked, false);
  assert.deepEqual((await state()).published_draft_ids, []);
});

test('the job says what happened, and leaves changing the database to the app', async () => {
  await t.query('UPDATE kb_state SET locked_by = $1, locked_until = $2', ['another run', isoAfter(60000)]);
  assert.equal(await runSyncJob(), 'Another sync is still running.');
  await t.query('UPDATE kb_state SET locked_until = NULL');

  const newest = (await t.query('DELETE FROM schema_migrations WHERE filename = (SELECT max(filename) FROM schema_migrations) RETURNING filename')).rows[0].filename;
  assert.match(await runSyncJob(), new RegExp(`hasn't made the database ready for this version yet \\(${newest}\\)`));
  assert.deepEqual([google.calls, (await t.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [newest])).rows], [[], []]);
  await t.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [newest]);

  wordpress.down = true;
  assert.match(await runSyncJob(), /^Synced, with a problem: WordPress didn't say which pages are live/);
  config.gemini.apiKey = '';
  await assert.rejects(runSyncJob(), /The knowledge base is off/);
});

test('the job sees to the blogs\' Google Docs, too: writing one is no reason to list the documents, and a problem there stops nothing', async () => {
  await syncKnowledgeBase();
  const { rows: [blog] } = await t.query(`
    INSERT INTO blogs (topic, stage, body, created_by_user_id, updated_by_user_id) VALUES ('A blog', 'senior_review', '<p>Text</p>', $1, $1) RETURNING id
  `, [admin.id]);
  await t.query("INSERT INTO blog_docs (blog_id, folder_id, doc_id) VALUES ($1, 'blog-folder', 'blog-doc')", [blog.id]);
  google.changes.push('blog-folder', 'blog-doc');
  google.calls = [];
  assert.equal(await runSyncJob(), 'Synced.');
  assert.deepEqual(google.calls, ['/drive/changes']);

  config.blogs.folderId = 'not-shared-with-us';
  assert.match(await runSyncJob(), /^Blogs not saved to Google Drive: .+ Synced\.$/);
  config.blogs.folderId = '';
  await t.query('DELETE FROM blogs');
});

test('the job sends the approved blogs to WordPress, too', async () => {
  await syncKnowledgeBase();
  await t.query(`
    INSERT INTO blogs (topic, title, slug, stage, body, created_by_user_id, updated_by_user_id) VALUES ('A blog', 'A blog', 'a-blog', 'wp_draft', '<p>Text</p>', $1, $1)
  `, [admin.id]);
  assert.equal(await runSyncJob(), 'Synced.', 'not before blogs have a website of their own');
  Object.assign(config.blogs.wordpress, { siteUrl: 'http://127.0.0.1:9', appUser: 'blogs', appPassword: 'x' });
  assert.equal(await runSyncJob(), 'Blogs not sent to WordPress, with a problem: 1. Synced.');
  Object.assign(config.blogs.wordpress, { siteUrl: '', appUser: '', appPassword: '' });
  await t.query('DELETE FROM blogs');
});

test('a sync that was asked for and went wrong is done again at the next run', async () => {
  await syncKnowledgeBase();
  wordpress.down = true;
  assert.match((await fullSync()).problem, /asked again at the next sync/);
  wordpress.down = false;
  wordpress.add('course', 'NMIMS Online MBA', 'https://site.test/nmims-mba/');
  assert.deepEqual(await syncKnowledgeBase(), OK);
  assert.equal((await pageCalled('NMIMS Online MBA program')).wp_url, 'https://site.test/nmims-mba/');
  google.calls = [];
  await syncKnowledgeBase();
  assert.deepEqual(google.calls, ['/drive/changes']);
});

test('a job that no longer runs, or stopped halfway, is noticed', async () => {
  await syncKnowledgeBase();
  await t.query('UPDATE kb_state SET last_synced_at = $1', [isoAfter(-4 * HOUR)]);
  assert.equal((await overview()).problem, null); // the app does it itself, and may have been asleep
  config.knowledgeBase.syncedByJob = true;
  assert.match((await overview()).problem, /hasn't run for over 3 hours/);
  await t.query('UPDATE kb_state SET last_synced_at = $1', [isoAfter(-HOUR)]);
  assert.equal((await overview()).problem, null);
  await t.query('UPDATE kb_state SET locked_by = $1, locked_until = $2', ['a run', isoAfter(60000)]);
  assert.equal((await overview()).problem, null);
  await t.query('UPDATE kb_state SET locked_until = $1', [isoAfter(-1000)]);
  assert.match((await overview()).problem, /stopped halfway/);
});

// ---------------------------------------------------------------- the Admin's screen

test('the screen shows what was read, what couldn\'t be, and the facts', async () => {
  google.files.get('nmims-bba').text = '';
  google.locked.add('blogs');
  google.sheet.push(['9', 'NMIMS', 'Online MCA', '', 'Course Page', 'A row without a link', 'General', '', '']);
  wordpress.add('course', 'NMIMS Online MBA', 'https://site.test/nmims-mba/');
  await syncKnowledgeBase();
  assert.equal((await overview()).readingFacts, true);
  await syncKnowledgeBase();

  const { lastSyncedAt, pageTypes, problems, ...rest } = await overview();
  assert.ok(lastSyncedAt > isoAfter(-HOUR));
  assert.equal(pageTypes.length, 1);
  assert.deepEqual({ ...pageTypes[0], lastTitle: null }, {
    pageType: 'course', total: 2, indexed: 1, failed: 1, live: 1, lastChangedAt: '2026-12-01T10:00:00.000Z', lastTitle: null
  });
  assert.equal(problems.total, 1);
  assert.deepEqual({ ...problems.pages[0], id: 0 }, {
    id: 0, title: 'NMIMS Online BBA program', pageType: 'course', driveFileId: 'nmims-bba', draftId: null, blogId: null, reason: 'The doc is empty.'
  });
  assert.deepEqual(rest, {
    configured: true, syncing: false, asked: false, problem: null, readingFacts: false,
    lockedFolders: [{ pageType: 'blog', id: 'blogs' }],
    leftOut: [{ title: 'A row without a link', reason: 'The content sheet has no link for it.' }],
    facts: { total: 1, checked: 0, noSource: 0, conflicts: 0 }
  });
});

test('an Admin marks a fact as checked, once its page says it', async () => {
  await syncKnowledgeBase();
  await syncKnowledgeBase();
  const facts = async (view) => (await t.api(admin, 'GET', `/api/knowledge-base/facts?view=${view}`)).body.facts;
  const [fee] = await facts('all');
  assert.deepEqual(
    [fee.university, fee.mode, fee.program, fee.type, fee.unit, fee.value, fee.status, fee.pageTitle, fee.driveFileId, fee.checkedAt],
    ['NMIMS Online', 'online', 'MBA', 'fee', 'total', 'Rs 1,79,000', 'matches', 'NMIMS Online MBA program', 'nmims-mba', null]
  );
  assert.deepEqual(await facts('to-look-at'), []);

  const check = (checked, id = fee.id) => t.api(admin, 'PATCH', `/api/knowledge-base/facts/${id}`, { checked });
  assert.equal((await check(true)).status, 200);
  assert.equal((await facts('all'))[0].checkedBy, 'Sync Admin');
  assert.equal((await check(false)).status, 200);
  assert.equal((await facts('all'))[0].checkedAt, null);

  await t.query('UPDATE kb_facts SET quote_found = false');
  assert.equal((await check(true)).status, 409);
  assert.equal((await facts('to-look-at')).length, 1);
  assert.equal((await check('yes')).status, 400);
  assert.equal((await check(true, 'x')).status, 404);
});

test('"Sync now" answers at once, and the sync goes on by itself', async () => {
  const { status, body } = await t.api(admin, 'POST', '/api/knowledge-base/sync', {});
  assert.deepEqual([status, body.syncing], [202, true]);
  await syncKnowledgeBase();
  assert.equal((await overview()).syncing, false);
  assert.equal((await pageCalled('NMIMS Online MBA program')).status, 'indexed');
});

test('only an Admin gets any of it', async () => {
  for (const [method, path] of [['GET', ''], ['POST', '/sync'], ['GET', '/facts'], ['PATCH', '/facts/1']]) {
    assert.equal((await t.api(senior, method, `/api/knowledge-base${path}`, method === 'GET' ? undefined : {})).status, 403, `${method} ${path}`);
    assert.equal((await t.api(null, method, `/api/knowledge-base${path}`, method === 'GET' ? undefined : {})).status, 401, `${method} ${path}`);
  }
});

test('until it\'s switched on, nothing runs', async () => {
  config.gemini.apiKey = '';
  assert.equal(startKnowledgeBaseLoop(), false);
  assert.deepEqual(await overview(), { configured: false });
  assert.equal((await t.api(admin, 'POST', '/api/knowledge-base/sync', {})).status, 409);
  await addDraft(AMITY_ID, 'university', amity());
  assert.equal((await t.api(admin, 'POST', `/api/drafts/${AMITY_ID}/publish-to-wordpress`)).status, 200);
  assert.deepEqual([google.calls, await pages()], [[], []]);
});

test('the screen is polled, so it asks the database for little', async () => {
  await t.query(`
    INSERT INTO kb_pages (source, drive_file_id, page_type, title, status, error, drive_revision)
    SELECT 'drive', 'doc-' || n, 'blog', 'A blog with a title of ordinary length, number ' || n, CASE WHEN n % 2 = 0 THEN 'failed' ELSE 'indexed' END,
      'The doc is empty.', '2026-12-01T10:00:00.000Z' FROM generate_series(1, 1200) n
  `);
  t.resetStats();
  const { problems } = await overview();
  assert.deepEqual([problems.total, problems.pages.length], [600, 50]);
  assert.ok(t.stats.bytes < 15000, `${t.stats.bytes} bytes`);
});
