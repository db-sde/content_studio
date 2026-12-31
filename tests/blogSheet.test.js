// Every blog with a Google Doc has a row in the "Blogs" tab of the team's content sheet: its name, its folder's link and
// where it is (server/blogDocs/sheet.js). A blog never gets a second row, and the team's own rows are never written to.
// Google is a stand-in on this machine.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { startGoogleDocs } from './helpers/googleDocsStub.js';
import { startSheet } from './helpers/sheetStub.js';
import { config } from '../server/config.js';
import { syncBlogRows } from '../server/blogDocs/sheet.js';
import { syncBlogDocs } from '../server/blogDocs/sync.js';
import { isoAfter } from '../server/utils/time.js';

let t, google, sheet, senior, admin;
before(async () => {
  t = await startTestApp();
  google = await startGoogleDocs();
  sheet = await startSheet();
  senior = await t.createUser('Senior Sheet', 'senior');
  admin = await t.createUser('Admin Sheet', 'admin');
});
after(async () => { await sheet.close(); await google.close(); await t.close(); });
beforeEach(async () => {
  await t.query('DELETE FROM blogs');
  google.reset();
  sheet.reset();
  config.blogs.sheetRows = true;
});

const HEADINGS = ['Complete list of all blog names', 'Drive links for all blogs', 'Status'];
const TEAMS_ROWS = [['Is Online BBA Worth It in 2026', 'https://drive.google.com/drive/folders/the-teams-own-folder?usp=sharing'], ['mba after bcom']];
const UP_TO_DATE = 'Blogs brought up to date in the content sheet: 1.';

// A blog that has its Doc.
async function addBlog(title, stage = 'senior_review') {
  const { rows: [{ id }] } = await t.query(`
    INSERT INTO blogs (topic, title, stage, body, senior_user_id, created_by_user_id, updated_by_user_id) VALUES ('The topic', $1, $2, '<p>Text</p>', $3, $3, $3) RETURNING id
  `, [title, stage, senior.id]);
  await syncBlogDocs();
  return id;
}
const set = (id, column, value) => t.query(`UPDATE blogs SET ${column} = $2 WHERE id = $1`, [id, value]);
const folderLink = async (id) => `https://drive.google.com/drive/folders/${(await t.query('SELECT folder_id FROM blog_docs WHERE blog_id = $1', [id])).rows[0].folder_id}`;
const read = async (id) => (await t.api(admin, 'GET', `/api/blogs/${id}`)).body.blog;
const onBoard = async (id) => (await t.api(admin, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id);

// ---------------------------------------------------------------- switched off (BLOG_SHEET_ROWS)
test('without the setting nothing is read or written, no blog shows a problem, and its row comes once it\'s on', async () => {
  config.blogs.sheetRows = false;
  const id = await addBlog('Online MBA');
  assert.equal(await syncBlogRows(), '');
  assert.deepEqual([sheet.calls, sheet.texts()[3], (await read(id)).doc.sheetProblem, (await onBoard(id)).sheet_problem], [[], undefined, null, null]);
  config.blogs.sheetRows = true;
  assert.equal(await syncBlogRows(), UP_TO_DATE);
});

// ---------------------------------------------------------------- the row
test('a blog gets one row: its name, its folder\'s link and where it is, under a new heading for that', async () => {
  const id = await addBlog('Online MBA: the "real" cost');
  assert.equal(await syncBlogRows(), UP_TO_DATE);
  const link = await folderLink(id);
  assert.deepEqual(sheet.texts(), [HEADINGS, ...TEAMS_ROWS, ['Online MBA: the "real" cost', link, 'Senior review']]);
  assert.equal(sheet.rows[3][1].hyperlink, link);

  // Nothing changed, so Google isn't asked anything.
  sheet.calls = [];
  assert.equal(await syncBlogRows(), '');
  assert.deepEqual(sheet.calls, []);
});

test('the row follows the blog: its stage, also when it\'s rejected, and its name', async () => {
  const id = await addBlog('');
  await syncBlogRows();
  assert.equal(sheet.texts()[3][0], 'The topic', 'the topic, until there\'s a title');
  for (const [stage, status] of [['admin_review', 'Admin review'], ['checks', 'Checks'], ['rejected', 'Rejected']]) {
    await set(id, 'stage', stage);
    assert.equal(await syncBlogRows(), UP_TO_DATE);
    assert.equal(sheet.texts()[3][2], status);
  }
  await set(id, 'title', '=SUM(1,2) is no formula');
  await syncBlogRows();
  assert.deepEqual(sheet.texts(), [HEADINGS, ...TEAMS_ROWS, ['=SUM(1,2) is no formula', await folderLink(id), 'Rejected']]);
});

test('several blogs are written in one go, and only what\'s due', async () => {
  const [first, second] = [await addBlog('First'), await addBlog('Second')];
  assert.equal(await syncBlogRows(), 'Blogs brought up to date in the content sheet: 2.');
  assert.equal(sheet.writes(), 1);
  await addBlog('Third');
  await set(first, 'stage', 'admin_review');
  assert.equal(await syncBlogRows(), 'Blogs brought up to date in the content sheet: 2.');
  assert.deepEqual(sheet.texts().slice(3).map(row => [row[0], row[2]]), [['First', 'Admin review'], ['Second', 'Senior review'], ['Third', 'Senior review']]);
  assert.equal(sheet.texts()[4][1], await folderLink(second));
});

test('a blog without a Doc has no row, and without the settings nothing happens', async () => {
  await t.query("INSERT INTO blogs (topic, stage, created_by_user_id, updated_by_user_id) VALUES ('Only a topic', 'topic_approved', $1, $1)", [admin.id]);
  assert.equal(await syncBlogRows(), '');
  await addBlog('Written');
  config.knowledgeBase.sheetId = '';
  assert.equal(await syncBlogRows(), '');
  config.knowledgeBase.sheetId = 'content-sheet';
  config.blogs.folderId = '';
  assert.equal(await syncBlogRows(), '');
  assert.deepEqual(sheet.calls, []);
});

// ---------------------------------------------------------------- people work in the sheet, too
test('rows may be sorted, and columns moved: the blog\'s own row is still the one that changes', async () => {
  const id = await addBlog('Ours');
  await syncBlogRows();
  const [headings, ...rows] = sheet.rows;
  sheet.rows = [headings, ...rows.reverse()].map(row => [{}, row[2] || {}, row[1] || {}, row[0] || {}]);
  const before = sheet.texts();
  await set(id, 'stage', 'admin_review');
  await syncBlogRows();
  before[1][1] = 'Admin review';
  assert.deepEqual(sheet.texts(), before);
});

test('a row is known by its link, also behind other words or as a chip', async () => {
  const id = await addBlog('Ours');
  await syncBlogRows();
  const link = await folderLink(id);
  for (const [stage, cell] of [['admin_review', { formattedValue: 'Folder', hyperlink: `${link}?usp=sharing` }], ['checks', { formattedValue: 'Ours', chipRuns: [{ chip: { richLinkProperties: { uri: link } } }] }]]) {
    sheet.rows[3][1] = cell;
    await set(id, 'stage', stage);
    await syncBlogRows();
    assert.equal(sheet.rows.length, 4);
    assert.deepEqual(sheet.rows[3][1], cell, 'the link stays as the person left it');
  }
  assert.equal(sheet.texts()[3][2], 'Checks');
});

test('what a person changed in the row stays, and a row they took out isn\'t added again', async () => {
  const id = await addBlog('Ours');
  await syncBlogRows();
  sheet.rows[3][0] = { formattedValue: 'Ours (Priya)' };
  await set(id, 'stage', 'admin_review');
  await syncBlogRows();
  assert.deepEqual([sheet.texts()[3][0], sheet.texts()[3][2]], ['Ours (Priya)', 'Admin review']);

  sheet.rows.pop();
  await set(id, 'stage', 'checks');
  assert.equal(await syncBlogRows(), '');
  assert.deepEqual(sheet.texts(), [HEADINGS, ...TEAMS_ROWS]);
  assert.equal((await read(id)).doc.sheetProblem, null);
});

test('a "Status" the team already has is used; a new one goes in the first empty column, and gets one if there is none', async () => {
  await addBlog('Ours');
  sheet.rows[0] = [{ formattedValue: 'status ' }, { formattedValue: 'Blog name' }, { formattedValue: 'Drive link' }];
  await syncBlogRows();
  assert.deepEqual([sheet.texts()[0], sheet.texts()[3].slice(0, 2)], [['status ', 'Blog name', 'Drive link'], ['Senior review', 'Ours']]);

  sheet.reset();
  await addBlog('Another');
  sheet.columnCount = 3;
  sheet.rows[2][2] = { formattedValue: 'A note without a heading' };
  sheet.rows[2][1] = {};
  await syncBlogRows();
  assert.equal(sheet.columnCount, 4);
  assert.deepEqual(sheet.texts()[0], ['Complete list of all blog names', 'Drive links for all blogs', '', 'Status']);
  assert.deepEqual(sheet.texts()[2], ['mba after bcom', '', 'A note without a heading']);
  assert.equal(sheet.texts()[3][3], 'Senior review');
});

// ---------------------------------------------------------------- never twice
test('when Google\'s answer gets lost, the row isn\'t added a second time', async () => {
  const id = await addBlog('Ours');
  sheet.failures = [{ on: /batchUpdate/, status: 503, afterwards: true }];
  assert.match(await syncBlogRows(), /^Blogs not up to date in the content sheet: Google is busy/);
  assert.equal(sheet.writes(), 1, 'not sent again by itself');
  await set(id, 'stage', 'admin_review');
  assert.equal(await syncBlogRows(), UP_TO_DATE);
  assert.deepEqual(sheet.texts().slice(3), [['Ours', await folderLink(id), 'Admin review']]);
});

test('two runs at the same time add one row; one that was stopped halfway doesn\'t hold the blog for long', async () => {
  const id = await addBlog('Ours');
  await Promise.all([syncBlogRows(), syncBlogRows()]);
  assert.equal(sheet.rows.length, 4);

  await set(id, 'stage', 'admin_review');
  await t.query('UPDATE blog_docs SET busy_until = $1', [isoAfter(60000)]);
  assert.equal(await syncBlogRows(), '');
  await t.query('UPDATE blog_docs SET busy_until = $1', [isoAfter(-1000)]);
  assert.equal(await syncBlogRows(), UP_TO_DATE);
});

test('a folder that had to be made again gets its new link in the same row', async () => {
  const id = await addBlog('Ours');
  await syncBlogRows();
  const old = await folderLink(id);
  google.files.delete(google.docs()[0].id);
  google.files.delete(google.folders()[0].id);
  await syncBlogDocs();
  const link = await folderLink(id);
  assert.notEqual(link, old);
  await syncBlogRows();
  assert.deepEqual(sheet.texts().slice(3), [['Ours', link, 'Senior review']]);
  assert.equal(sheet.rows[3][1].hyperlink, link);
});

// ---------------------------------------------------------------- when something is wrong
test('a login that may only read the sheet, or can\'t open it, is a problem people see, until it works', async () => {
  const id = await addBlog('Ours');
  sheet.mayWrite = false;
  assert.match(await syncBlogRows(), /^Blogs not up to date in the content sheet: .*has to be an Editor of it\.$/);
  assert.match((await read(id)).doc.sheetProblem, /may only look at the content sheet/);
  assert.match((await onBoard(id)).sheet_problem, /may only look at/);
  assert.equal((await read(id)).doc.problem, null, 'its Doc is fine');
  assert.deepEqual(sheet.texts()[0].length, 2, 'nothing was written');

  sheet.shared = false;
  await syncBlogRows();
  assert.match((await read(id)).doc.sheetProblem, /can't open the content sheet/);

  Object.assign(sheet, { shared: true, mayWrite: true });
  assert.equal(await syncBlogRows(), UP_TO_DATE);
  assert.equal((await read(id)).doc.sheetProblem, null);
  assert.equal((await onBoard(id)).sheet_problem, null);
});

test('a tab that\'s gone or has other headings is left alone, with a word on what\'s missing', async () => {
  const id = await addBlog('Ours');
  sheet.failures = [{ on: /^GET/, status: 400, reason: 'INVALID_ARGUMENT', message: "Unable to parse range: 'Blogs'" }];
  await syncBlogRows();
  assert.equal((await read(id)).doc.sheetProblem, 'The content sheet has no tab called "Blogs".');

  for (const headings of [['Is Online BBA Worth It'], ['Blog name', 'Status'], []]) {
    sheet.rows[0] = headings.map(formattedValue => ({ formattedValue }));
    await syncBlogRows();
    assert.match((await read(id)).doc.sheetProblem, /needs a heading with the word "name" and one with the word "link"/);
  }
  assert.equal(sheet.writes(), 0);
});
