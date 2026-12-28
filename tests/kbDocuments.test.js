// The knowledge base (blog automation, phase 3): finding the team's Google Docs, telling which
// university and program each is about, and reading their text. Google Drive and Sheets are a stand-in on
// this machine; the labelling rules are also run on the real content sheet's 806 rows
// (fixtures/content-sheet-map.json, without the links to the documents).
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { startTestApp } from './helpers/testApp.js';
import { config } from '../server/config.js';
import { DOC, FOLDER, SHORTCUT, WORD_FILES, __setGoogleForTests } from '../server/integrations/googleDrive.js';
import { listUniversities, listAllPrograms } from '../server/repositories/universitiesRepo.js';
import { labelDocument, readCourse } from '../server/kb/tagging.js';
import { cleanMarkdown } from '../server/kb/sections.js';
import { syncDocumentList, readDocument, readMap, knowledgeBaseConfigured } from '../server/kb/documents.js';

const TOKEN = 'test-google-token';
const HEADINGS = ['No.', 'University / Scope', 'Course', 'Specialization', 'Page Type', 'Exact Page Name', 'Source Folder', 'Google Doc Link', 'File ID'];

// Google as the app sees it: files with a parent folder, one sheet, and ways to make it misbehave.
async function startGoogle() {
  const google = { files: new Map(), locked: new Set(), sheet: [], calls: [], failures: [], pageSize: 1000 };
  const app = express();
  const notFound = (res) => res.status(404).json({ error: { code: 404, message: 'File not found', errors: [{ reason: 'notFound' }] } });
  const visible = (id) => google.files.has(id) && !google.locked.has(id);
  const asFile = ({ id, name, mimeType, modifiedTime, trashed = false, target }) => ({
    id, name, mimeType, modifiedTime, trashed, ...(target ? { shortcutDetails: { targetId: target, targetMimeType: google.files.get(target).mimeType } } : {})
  });
  app.use((req, res, next) => {
    google.calls.push(req.path);
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.status(401).json({ error: { code: 401, message: 'Invalid Credentials' } });
    const failure = google.failures.shift();
    return failure ? res.status(failure.status).json({ error: { code: failure.status, message: 'No', errors: [{ reason: failure.reason }] } }) : next();
  });
  app.get('/drive/files', (req, res) => {
    const parent = /^'([^']+)' in parents and trashed = false$/.exec(req.query.q)[1];
    // Google shows an empty folder, not an error, when it won't show the folder.
    const inside = visible(parent) ? [...google.files.values()].filter(f => f.parent === parent && !f.trashed) : [];
    const from = Number(req.query.pageToken || 0);
    const to = from + google.pageSize;
    res.json({ files: inside.slice(from, to).map(asFile), ...(to < inside.length ? { nextPageToken: String(to) } : {}) });
  });
  app.get('/drive/files/:id', (req, res) => (visible(req.params.id) ? res.json(asFile(google.files.get(req.params.id))) : notFound(res)));
  app.get('/drive/files/:id/export', (req, res) => {
    if (!visible(req.params.id)) return notFound(res);
    assert.equal(req.query.mimeType, 'text/markdown');
    return res.type('text/markdown').send(google.files.get(req.params.id).text || '');
  });
  app.get('/sheets/spreadsheets/:id/values/:range', (req, res) => {
    assert.equal(req.params.range, "'University Course Map'!A:Z");
    res.json({ range: req.params.range, values: google.sheet });
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  config.google.driveUrl = `${url}/drive`;
  config.google.sheetsUrl = `${url}/sheets`;

  google.add = (id, { name = id, parent = null, mimeType = DOC, modifiedTime = '2026-12-01T10:00:00.000Z', ...rest } = {}) =>
    google.files.set(id, { id, name, parent, mimeType, modifiedTime, ...rest });
  // A row of the content sheet, and the document it links to.
  google.addPage = (id, { scope, course, specialization = 'Not applicable (course page)', pageType = 'Course Page', title, parent }) => {
    google.sheet.push([String(google.sheet.length), scope, course, specialization, pageType, title, 'General', `https://docs.google.com/document/d/${id}/edit`, id]);
    google.add(id, { name: title, parent });
  };
  google.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return google;
}

let t, google, lists;
before(async () => {
  t = await startTestApp();
  google = await startGoogle();
  lists = { universities: await listUniversities(), programs: await listAllPrograms() };
});
after(async () => { await google.close(); await t.close(); });

beforeEach(async () => {
  await t.query('DELETE FROM kb_pages');
  __setGoogleForTests({ token: async () => TOKEN, retryDelays: [1, 1] });
  config.knowledgeBase.sheetId = 'sheet-1';
  config.knowledgeBase.folders = [{ pageType: 'course', id: 'courses' }, { pageType: 'specialization', id: 'specializations' }, { pageType: 'blog', id: 'blogs' }];
  Object.assign(google, { calls: [], failures: [], pageSize: 1000, sheet: [HEADINGS] });
  google.files.clear();
  google.locked.clear();
  for (const id of ['courses', 'specializations', 'blogs']) google.add(id, { mimeType: FOLDER });
  google.addPage('nmims-mba', { scope: 'NMIMS', course: 'Online MBA', title: 'NMIMS Online MBA program', parent: 'courses' });
});

const pages = async () => Object.fromEntries((await t.query('SELECT * FROM kb_pages')).rows.map(p => [p.drive_file_id, p]));
const universityName = (id) => lists.universities.find(u => u.id === id)?.shortName ?? null;
const programName = (id) => {
  const p = lists.programs.find(x => x.id === id);
  return p ? [p.mode, p.program, p.specialization].filter(Boolean).join(' / ') : null;
};
const label = (doc) => {
  const { universityId, programId, ...rest } = labelDocument(doc, lists);
  return { ...rest, university: universityName(universityId), program: programName(programId) };
};

// ---------------------------------------------------------------- telling what a document is
test('the real content sheet: every page gets its university and program, except the four it leaves unclear', () => {
  const rows = JSON.parse(fs.readFileSync(new URL('./fixtures/content-sheet-map.json', import.meta.url), 'utf8'));
  const labelled = rows.map(([scope, course, specialization, pageType, title]) => ({ scope, course, title, ...label({ title, row: { scope, course, specialization, pageType } }) }));

  const byType = {};
  for (const { pageType } of labelled) byType[pageType] = (byType[pageType] || 0) + 1;
  assert.deepEqual(byType, { course: 145, specialization: 602, category: 59 });
  assert.deepEqual(labelled.filter(d => d.skipped).map(d => d.title), ['Dedicated Specialization Page Format']);
  assert.deepEqual(labelled.filter(d => d.labelProblem).map(d => [d.title, d.university, d.labelProblem]), [
    ['DPU Online BBA program', null, 'The content sheet has "D.Y. Patil University (location unspecified)" as its university, which isn\'t clearly one from the list. It may be DPU Navi Mumbai Online or DPU Pune Online.'],
    ['DPU Pune Online BBA in General', null, 'The content sheet says DPU Navi Mumbai Online, but the doc\'s title says DPU Pune Online.'],
    ['DPU Pune Online BBA in Logistics & Supply Chain', null, 'The content sheet says DPU Navi Mumbai Online, but the doc\'s title says DPU Pune Online.'],
    ['Untitled document', null, 'The content sheet has "Unspecified" as its university, which isn\'t clearly one from the list.']
  ]);
  const clear = labelled.filter(d => ['course', 'specialization'].includes(d.pageType) && !d.labelProblem);
  assert.equal(clear.length, 743);
  assert.ok(clear.every(d => d.university && d.program));

  // "Symbiosis" and "Chandigarh University" are two universities each: how the course is taught decides.
  const names = (scope, course) => [...new Set(clear.filter(d => d.scope === scope && d.course === course).map(d => d.university))];
  assert.deepEqual(names('Symbiosis', 'Distance MBA'), ['Symbiosis Distance Learning']);
  assert.deepEqual(names('Symbiosis', 'Online MBA'), ['Symbiosis Online']);
  assert.deepEqual(names('Chandigarh University', 'Distance MBA'), ['Chandigarh University Distance']);
  assert.deepEqual(names('Chandigarh University', 'Online BBA'), ['Chandigarh University Online']);
});

test('a document that isn\'t in the sheet is told by its title, or left for a person', () => {
  const known = [
    ['NMIMS Online MBA program', 'course', 'NMIMS Online', 'online / MBA'],
    ['Amity University Online BBA in Data Analytics', 'specialization', 'Amity University Online', 'online / BBA / Data Analytics'],
    ['Online MBA in Project Management from Manipal University Jaipur', 'specialization', 'Manipal University Jaipur Online', 'online / MBA / Project Management'],
    ['Chandigarh University Distance MBA in Finance', 'specialization', 'Chandigarh University Distance', 'distance / MBA / Finance']
  ];
  for (const [title, folderType, university, program] of known) {
    assert.deepEqual(label({ title, folderType }), { pageType: folderType, university, program, labelProblem: null, skipped: null }, title);
  }
  for (const title of ['Untitled document', 'Best Online MBA in India', 'DPU Online BBA program', 'NMIMS vs Amity Online MBA']) {
    const got = label({ title, folderType: 'course' });
    assert.equal(got.university, null, title);
    assert.match(got.labelProblem, /isn't in the content sheet, and its title doesn't clearly name one university/, title);
  }
  // The rest of this title isn't a specialization, and the list's "DY Patil" is the Pune one: not guessed.
  const other = label({ title: 'DY Patil University Online MBA program (Navi Mumbai)', folderType: 'course' });
  assert.equal(other.university, null);
  assert.match(other.labelProblem, /doesn't match a program/);
});

test('a blog may be about one university or none, and a category page is about none', () => {
  const blog = (title) => { const got = label({ title, folderType: 'blog' }); return [got.university, got.program, got.labelProblem]; };
  assert.deepEqual(blog('NMIMS Online MBA Fees 2026'), ['NMIMS Online', 'online / MBA', null]);
  assert.deepEqual(blog('Is an Online MBA Worth It?'), [null, null, null]);
  assert.deepEqual(blog('NMIMS vs Amity: Which Online MBA?'), [null, null, null]);
  const category = label({ title: 'Untitled document', row: { scope: 'Not University-Specific', course: 'Online MCA', specialization: 'Cyber Security & Blockchain', pageType: 'Category Specialization Page' } });
  assert.deepEqual(category, { pageType: 'category', university: null, program: null, labelProblem: null, skipped: null });
});

test('a program missing from the list keeps the university and says what to add', () => {
  const got = label({ title: 'NMIMS Online MBA in Space Law', row: { scope: 'NMIMS', course: 'Online MBA', specialization: 'Space Law', pageType: 'Specialization Page' } });
  assert.deepEqual([got.university, got.program, got.labelProblem], ['NMIMS Online', null, '"Online MBA in Space Law" isn\'t in NMIMS Online\'s program list.']);
  assert.deepEqual(readCourse('One-Year Online MBA'), { mode: 'online', programs: ['oneyearmba', 'executivemba'] });
  assert.deepEqual(readCourse('Distance MBA'), { mode: 'distance', programs: ['mba'] });
});

// ---------------------------------------------------------------- the list of documents
test('documents come from the sheet and from the folders inside the content folders', async () => {
  google.add('amity', { name: 'Amity', parent: 'specializations', mimeType: FOLDER });
  google.addPage('amity-bba', { scope: 'Amity University', course: 'Online BBA', specialization: 'Data Analytics', pageType: 'Specialization Page', title: 'Amity University Online BBA in Data Analytics', parent: 'amity' });
  google.addPage('outside', { scope: 'Amity University', course: 'Online MBA', title: 'Amity University Online MBA program' }); // in no content folder
  google.add('blog-1', { name: 'Is an Online MBA Worth It?', parent: 'blogs' });
  google.add('blog-2', { name: 'NMIMS Online MBA Fees 2026' });
  google.add('link', { name: 'Shortcut', parent: 'blogs', mimeType: SHORTCUT, target: 'blog-2' });
  google.add('loop', { name: 'Back to the start', parent: 'amity', mimeType: SHORTCUT, target: 'specializations' });
  google.add('picture', { parent: 'blogs', mimeType: 'image/png' });
  google.pageSize = 1; // Google hands over long lists in parts

  const result = await syncDocumentList();
  assert.deepEqual(result, {
    total: 5, byType: { course: 2, specialization: 1, blog: 2 }, added: 5, changed: 0, removed: 0,
    unopened: 0, skipped: 0, unlabelled: 0, lockedFolders: [], leftOut: []
  });
  const saved = await pages();
  assert.deepEqual(Object.keys(saved).sort(), ['amity-bba', 'blog-1', 'blog-2', 'nmims-mba', 'outside']);
  assert.ok(Object.values(saved).every(p => p.status === 'pending' && p.drive_revision === '2026-12-01T10:00:00.000Z'));
  assert.equal(universityName(saved['amity-bba'].university_id), 'Amity University Online');
  assert.equal(programName(saved['amity-bba'].program_id), 'online / BBA / Data Analytics');
  assert.equal(saved['blog-2'].page_type, 'blog');
  assert.equal(universityName(saved['blog-2'].university_id), 'NMIMS Online');
});

test('only new, edited or relabelled documents are read again', async () => {
  google.add('blog-1', { name: 'A blog', parent: 'blogs' });
  await syncDocumentList();
  await t.query("UPDATE kb_pages SET status = 'indexed', content_hash = 'abc', attempts = 2");

  assert.deepEqual([(await syncDocumentList()).added, (await syncDocumentList()).changed], [0, 0]);
  assert.ok(Object.values(await pages()).every(p => p.status === 'indexed'));

  google.files.get('blog-1').modifiedTime = '2026-12-02T10:00:00.000Z';
  assert.equal((await syncDocumentList()).changed, 1);
  let saved = await pages();
  assert.deepEqual([saved['blog-1'].status, saved['blog-1'].attempts, saved['blog-1'].content_hash], ['pending', 0, 'abc']);
  assert.equal(saved['nmims-mba'].status, 'indexed');

  // The sheet is corrected: the facts have to be found again for the other program.
  google.sheet[1][2] = 'Online BBA';
  await syncDocumentList();
  saved = await pages();
  assert.deepEqual([programName(saved['nmims-mba'].program_id), saved['nmims-mba'].status, saved['nmims-mba'].content_hash], ['online / BBA', 'pending', null]);
});

test('a document that failed to read waits for its next try, unless it is edited', async () => {
  await syncDocumentList();
  await t.query("UPDATE kb_pages SET status = 'failed', error = 'Google is busy (503).', attempts = 3, next_attempt_at = '2099-01-01T00:00:00Z'");
  await syncDocumentList();
  assert.deepEqual([(await pages())['nmims-mba'].status, (await pages())['nmims-mba'].attempts], ['failed', 3]);
  google.files.get('nmims-mba').modifiedTime = '2026-12-05T10:00:00.000Z';
  await syncDocumentList();
  const page = (await pages())['nmims-mba'];
  assert.deepEqual([page.status, page.error, page.attempts], ['pending', null, 0]);
  assert.ok(page.next_attempt_at < '2099');
});

test('a document that can\'t be read is listed with the reason, and read once it can be', async () => {
  google.addPage('hidden', { scope: 'Amity University', course: 'Online MBA', title: 'Amity University Online MBA program' });
  google.locked.add('hidden');
  google.addPage('binned', { scope: 'Amity University', course: 'Online BBA', title: 'Amity University Online BBA program' });
  google.files.get('binned').trashed = true;
  google.add('word', { name: 'A blog.docx', parent: 'blogs', mimeType: WORD_FILES[0] });
  google.sheet.push(['5', 'NMIMS', 'Online MBA', 'Template / specialization not specified', 'Specialization Page', 'Page Format', '', '', 'format']);
  google.add('format', { name: 'Page Format' });
  google.sheet.push(['6', 'NMIMS', 'Online BBA', '', 'Course Page', 'No link', '', '', '']);

  const result = await syncDocumentList();
  assert.deepEqual([result.total, result.unopened, result.skipped], [5, 3, 1]);
  assert.deepEqual(result.leftOut, [{ title: 'No link', reason: 'The content sheet has no link for it.' }]);
  let saved = await pages();
  assert.match(saved.hidden.error, /can't open it: it was deleted, or it isn't shared/);
  assert.match(saved.binned.error, /bin/);
  assert.match(saved.word.error, /Word file/);
  assert.deepEqual([saved.format.status, saved.format.error], ['skipped', 'It\'s a template, not a page.']);
  assert.equal(universityName(saved.hidden.university_id), 'Amity University Online'); // still labelled

  google.locked.clear();
  await syncDocumentList();
  saved = await pages();
  assert.deepEqual([saved.hidden.status, saved.hidden.error], ['pending', null]);
});

test('a document gone from Drive is marked as removed, but not while a folder can\'t be opened', async () => {
  google.add('blog-1', { name: 'A blog', parent: 'blogs' });
  await syncDocumentList();
  await t.query("UPDATE kb_pages SET status = 'indexed'");

  google.locked.add('blogs');
  const locked = await syncDocumentList();
  assert.deepEqual([locked.lockedFolders, locked.removed], [[{ pageType: 'blog', id: 'blogs' }], 0]);
  assert.equal((await pages())['blog-1'].status, 'indexed');

  google.locked.clear();
  google.files.get('blog-1').trashed = true;
  assert.equal((await syncDocumentList()).removed, 1);
  assert.equal((await pages())['blog-1'].status, 'removed');
  assert.equal((await syncDocumentList()).removed, 0);

  google.files.get('blog-1').trashed = false;
  await syncDocumentList();
  assert.equal((await pages())['blog-1'].status, 'pending');
});

test('a content sheet that isn\'t as expected changes nothing', async () => {
  await syncDocumentList();
  const good = google.sheet;
  google.sheet = [HEADINGS];
  await assert.rejects(syncDocumentList(), /tab is empty/);
  google.sheet = [HEADINGS.filter(h => h !== 'File ID'), good[1]];
  await assert.rejects(syncDocumentList(), /no column called "File ID"/);
  assert.equal((await pages())['nmims-mba'].status, 'pending');

  // Columns may move, and the link is used when the ID is missing.
  const [row] = readMap([['File ID', ...HEADINGS.slice(0, 8)], ['', '1', 'NMIMS', 'Online MBA', '', 'Course Page', 'A page', '', 'https://docs.google.com/document/d/abc-123_X/edit?usp=drivesdk']]);
  assert.deepEqual(row, { scope: 'NMIMS', course: 'Online MBA', specialization: '', pageType: 'Course Page', title: 'A page', fileId: 'abc-123_X' });
});

test('it is off until it has a sheet and folders, and a mistake in the folders is named', async () => {
  config.knowledgeBase.folders = [{ pageType: 'blogs', id: 'x' }];
  await assert.rejects(syncDocumentList(), /KB_FOLDERS has "blogs:x"/);
  config.knowledgeBase.folders = [];
  assert.equal(knowledgeBaseConfigured(), false);
  await assert.rejects(syncDocumentList(), /knowledge base is off/);
  assert.equal(google.calls.length, 0);
});

// ---------------------------------------------------------------- reading
test('a document is read as clean text with its headings, lists and tables', async () => {
  const picture = `[image1]: <data:image/png;base64,${'A'.repeat(5000)}>`;
  google.files.get('nmims-mba').text = [
    '\uFEFF[Fees	3](#fees)', '', '# **NMIMS Online MBA** {#nmims-online-mba}', '', '![][image1]', '',
    'The fee is Rs 1,79,000 \\- payable in 4 parts\\. See fee\\_details. Ranked \\#45 and \\#46\\.', '', '', '',
    '## 1\\. Fees', '', '* EMI available', '', '| Program | Fee |', '| :---- | :---- |', '| MBA | Rs 1,79,000 |', '', '\\# not a heading', '', '# ', picture
  ].join('\r\n');
  const { text, hash } = await readDocument('nmims-mba');
  assert.equal(text, [
    '# NMIMS Online MBA', '', 'The fee is Rs 1,79,000 - payable in 4 parts. See fee_details. Ranked #45 and #46.', '',
    '## 1. Fees', '', '* EMI available', '', '| Program | Fee |', '| :---- | :---- |', '| MBA | Rs 1,79,000 |', '', '\\# not a heading'
  ].join('\n'));
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal((await readDocument('nmims-mba')).hash, hash);
  assert.equal(cleanMarkdown(null), '');
});

test('a document with nothing in it, too big or not shared says so', async () => {
  google.files.get('nmims-mba').text = '![][image1]\n\n---\n\n[image1]: <data:image/png;base64,AAAA>';
  await assert.rejects(readDocument('nmims-mba'), /The doc is empty/);
  google.failures = [{ status: 403, reason: 'exportSizeLimitExceeded' }];
  await assert.rejects(readDocument('nmims-mba'), { kind: 'too_big' });
  await assert.rejects(readDocument('nobody-knows'), { kind: 'missing' });
});

test('Google being busy is waited out; a refusal is not asked again', async () => {
  google.files.get('nmims-mba').text = 'Fees';
  google.failures = [{ status: 503 }, { status: 403, reason: 'userRateLimitExceeded' }];
  assert.equal((await readDocument('nmims-mba')).text, 'Fees');
  assert.equal(google.calls.length, 3);

  google.calls = [];
  google.failures = [{ status: 429 }, { status: 500 }, { status: 503 }];
  await assert.rejects(readDocument('nmims-mba'), { kind: 'unavailable' });
  assert.equal(google.calls.length, 3);

  google.calls = [];
  google.failures = [{ status: 403, reason: 'cannotExportFile' }];
  await assert.rejects(readDocument('nmims-mba'), { kind: 'refused' });
  assert.equal(google.calls.length, 1);
});

test('a sign-in that doesn\'t work is reported as that, and nothing is changed', async () => {
  await syncDocumentList();
  __setGoogleForTests({ token: async () => { throw new Error('no credentials'); }, retryDelays: [] });
  await assert.rejects(syncDocumentList(), { kind: 'signin', message: 'Content Studio couldn\'t sign in to Google (no credentials).' });
  __setGoogleForTests({ token: async () => 'expired', retryDelays: [] });
  await assert.rejects(syncDocumentList(), { kind: 'signin' });
  assert.equal((await pages())['nmims-mba'].status, 'pending');
});

test('Google\'s sign-in package has what the app uses', async () => {
  const { GoogleAuth } = await import('google-auth-library');
  assert.equal(typeof new GoogleAuth({ scopes: ['x'] }).getAccessToken, 'function');
});
