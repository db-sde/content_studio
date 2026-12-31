// The Admin's review of an automated blog, on the computer (src/blogs/ReviewPage.jsx) and on the phone (src/phone): approving it and taking that back, never while someone's
// changes in its Google Doc are missing here, and checks that only say "All clear" when everything was checked and is fine.
import './helpers/env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '@tiptap/pm/model';
import { startTestApp } from './helpers/testApp.js';
import { addKbPage } from './helpers/kbPages.js';
import { waitsForUser, withWhom } from '../src/blogs/boardRules.js';
import { describeText } from '../src/blogs/blogText.js';
import { BLOG_STAGES } from '../src/config/blogs.js';
import { activityLine, blogBadges, blogStatus } from '../src/phone/phoneLogic.js';
import { inShort, notClear, reviewChecks } from '../src/blogs/reviewChecks.js';

const SITE = 'https://degreebaba.com';
let t, senior, admin, second;
before(async () => {
  t = await startTestApp();
  senior = await t.createUser('Senior Review', 'senior');
  admin = await t.createUser('Admin Review', 'admin');
  second = await t.createUser('Second Admin', 'admin');
});
after(async () => { await t.close(); });

const read = async (id, user = admin) => (await t.api(user, 'GET', `/api/blogs/${id}`)).body.blog;
const save = async (id, changes, user = senior) => t.api(user, 'PUT', `/api/blogs/${id}`, { version: (await read(id)).version, changes });
const act = async (id, action, user = admin, extra = {}) => t.api(user, 'POST', `/api/blogs/${id}/actions`, { action, version: (await read(id)).version, ...extra });

let no = 0;
// A blog the Senior has sent to the Admin.
async function sentBlog({ note = 'Please check the fees', body = '<h2>Yes</h2><p>It is.</p>' } = {}) {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic: 'Is an online MBA valid?', keyword: 'online mba' })).body.blog;
  await save(id, { angle: 'Rules first' });
  await act(id, 'approve_topic', senior);
  await act(id, 'start_writing', senior);
  await save(id, { title: 'Is an Online MBA Valid?', body, seo_title: 'Online MBA', meta_description: 'What the rules say.', slug: `review-${++no}` });
  assert.equal((await act(id, 'send_to_admin', senior, note ? { message: note } : {})).body.blog.stage, 'admin_review');
  return id;
}

test('the Admin approves a blog, and takes that back', async () => {
  const id = await sentBlog();
  const { sent } = await read(id);
  assert.deepEqual([sent.by_name, sent.message], ['Senior Review', 'Please check the fees']);
  assert.equal((await act(id, 'approve', senior)).status, 403, 'only the Admin does');
  const notes = async () => (await t.query('SELECT count(*)::int AS n FROM notifications WHERE blog_id = $1', [id])).rows[0].n;
  const before = await notes();

  const approved = await act(id, 'approve');
  assert.deepEqual([approved.status, approved.body.blog.stage, approved.body.blog.updated_by_name], [200, 'wp_draft', 'Admin Review']);
  for (const user of [senior, admin]) assert.equal((await save(id, { title: 'Changed later' }, user)).status, 403, 'what was approved stays as it is');
  assert.equal((await t.api(admin, 'POST', `/api/blogs/${id}/overlap`, { version: approved.body.blog.version })).status, 403);
  const row = (await t.api(admin, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id);
  assert.deepEqual([row.stage, waitsForUser(row, admin), withWhom(row, admin)], ['wp_draft', false, '–'], 'it waits for nobody here');

  assert.equal((await act(id, 'take_back', senior)).status, 403);
  const back = await act(id, 'take_back');
  assert.deepEqual([back.body.blog.stage, back.body.blog.senior_name, back.body.blog.title, back.body.blog.sent], ['admin_review', 'Senior Review', 'Is an Online MBA Valid?', sent]);
  assert.equal(await notes(), before, 'nobody has to do anything about either');
  assert.equal((await save(id, { title: 'Changed now' }, admin)).status, 200);
  assert.equal((await act(id, 'send_back', admin, { message: 'Add a table' })).body.blog.stage, 'senior_review');
});

test('the note that came with a blog is the newest one, also when there is none', async () => {
  const id = await sentBlog();
  await act(id, 'send_back', admin, { message: 'Add a table' });
  assert.equal((await read(id)).sent.message, 'Please check the fees');
  const { blog } = (await act(id, 'send_to_admin', senior)).body;
  assert.equal(blog.sent.message, '');
  assert.deepEqual(blog.notes.map(n => n.message), ['Add a table', 'Please check the fees'], 'the earlier ones are still there');
});

test('a blog isn\'t approved while its Google Doc has changes that aren\'t here', async () => {
  const id = await sentBlog();
  await t.query("INSERT INTO blog_docs (blog_id, drive_hash) VALUES ($1, 'x')", [id]);
  const r = await act(id, 'approve');
  assert.deepEqual([r.status, r.body.code], [409, 'doc_changed']);
  assert.match(r.body.error, /Google Doc/);
  assert.equal((await read(id)).stage, 'admin_review');
  await t.query('UPDATE blog_docs SET drive_hash = NULL WHERE blog_id = $1', [id]);
  assert.equal((await act(id, 'approve')).body.blog.stage, 'wp_draft');
  await t.query("UPDATE blog_docs SET drive_hash = 'y' WHERE blog_id = $1", [id]);
  assert.equal((await act(id, 'take_back')).body.blog.stage, 'admin_review', 'taking it back is how that gets in');
});

test('only the blog the Admin has seen is approved, and only a whole one', async () => {
  const id = await sentBlog();
  const { version } = await read(id);
  await save(id, { title: 'Another title' }, second);
  const late = await t.api(admin, 'POST', `/api/blogs/${id}/actions`, { action: 'approve', version });
  assert.deepEqual([late.status, late.body.code], [409, 'changed_elsewhere']);
  await save(id, { meta_description: '' }, admin);
  const r = await act(id, 'approve');
  assert.equal(r.status, 409);
  assert.match(r.body.error, /the meta description/);
  assert.equal((await read(id)).stage, 'admin_review');
});

test('which links of a blog go to a live page of ours', async () => {
  await addKbPage(t, null, { title: 'Live', text: 'x', url: `${SITE}/live/` });
  await addKbPage(t, null, { title: 'Off', text: 'x', url: `${SITE}/off/` });
  await t.query("UPDATE kb_pages SET status = 'removed' WHERE title = 'Off'");
  const a = (href) => `<a href="${href}">words</a>`;
  const id = await sentBlog({ body: `<p>${a(`${SITE}/live`)} ${a(`${SITE}/live/#fees`)} ${a(`${SITE}/off/`)} ${a('https://example.test/')}</p><ul><li><p>${a(`${SITE}/other/`)}</p></li></ul>` });
  const { ownLinks } = await read(id);
  assert.deepEqual(ownLinks.map(l => [l.url.replace(/#.*/, '').replace(/\/$/, ''), l.live]), [[`${SITE}/live`, true], [`${SITE}/off`, false], [`${SITE}/other`, false]], 'each page once, and other websites not at all');
  assert.deepEqual((await read(await sentBlog())).ownLinks, []);
});

// ---------------------------------------------------------------- on the phone
const phoneList = async () => (await t.api(admin, 'GET', '/api/review/blogs')).body.items;

test('the phone\'s list: who sent a blog, with a note or not, its length and its links; approved ones stay in it', async () => {
  const link = (href, words) => `<a href="${href}">${words}</a>`;
  const body = `<h2>Is it <strong>val</strong>id?</h2><p>Yes,&nbsp;see ${link(`${SITE}/live/`, 'our guide')} and ${link('https://example.test/', 'theirs')}.</p>`
    + `<ul><li><p>One</p></li><li><p>Two ${link('https://www.degreebaba.com/b/', 'more')}</p></li></ul>`;
  const id = await sentBlog({ body });
  const mine = async () => (await phoneList()).find(b => b.id === id);
  let row = await mine();
  assert.deepEqual([row.stage, row.name, row.sent_by, row.has_note], ['admin_review', 'Is an Online MBA Valid?', 'Senior Review', true]);
  assert.deepEqual([row.words, row.own_links], [12, 2]);
  assert.ok(!('body' in row), 'the text itself isn\'t sent');

  t.resetStats();
  await phoneList();
  assert.ok(!t.stats.log.some(q => q.includes('own_links')), 'nothing changed, so no blog is read again');

  await act(id, 'approve');
  row = await mine();
  assert.deepEqual([row.stage, row.updated_by_name], ['wp_draft', 'Admin Review']);
  await act(id, 'take_back');
  await act(id, 'send_back', admin, { message: 'Add a table' });
  assert.equal(await mine(), undefined);
  await act(id, 'send_to_admin', senior);
  assert.equal((await mine()).has_note, false, 'the newest hand-over counts');
});

test('Activity on the phone: a blog\'s hand-overs and its approval, next to the pages\'', async () => {
  const id = await sentBlog();
  await act(id, 'send_back', admin, { message: 'Add a table' });
  await act(id, 'send_to_admin', senior);
  await t.query("INSERT INTO blog_docs (blog_id, drive_hash) VALUES ($1, 'x')", [id]);
  assert.equal((await act(id, 'approve')).status, 409);
  await t.query('UPDATE blog_docs SET drive_hash = NULL WHERE blog_id = $1', [id]);
  await act(id, 'approve');
  await act(id, 'take_back');
  const lines = async (user) => (await t.api(user, 'GET', '/api/review/activity')).body.activity.filter(a => a.blogId === id).map(a => {
    const { who, before, title, after, badge } = activityLine(a);
    return [`${who} ${before} ${title} ${after}`.trim(), badge, a.note, a.draftId];
  });
  const T = 'Is an Online MBA Valid?';
  assert.deepEqual((await lines(admin)).sort(), [
    [`Senior sent ${T} to you`, 'Admin review', 'Please check the fees', null],
    [`Senior sent ${T} to you`, 'Admin review', null, null],
    [`You approved ${T}`, 'Approved', null, null],
    [`You sent ${T} back to the Senior`, 'Sent back', 'Add a table', null]
  ].sort(), 'an approval that was refused isn\'t one');
  assert.ok((await lines(second)).some(([line]) => line === `Admin approved ${T}`));
  await assert.rejects(t.query("INSERT INTO draft_events (type, user_id) VALUES ('approved', $1)", [admin.id]), 'it\'s always about a page or a blog');
});

test('the badges in the phone\'s list: green only for what was checked, for the text as it is', () => {
  const FINE_ROW = { facts_checked: true, text_changed: false, facts_to_look_at: 0, parts_repeated: 0, copied_percent: 4, copied_over: false, copied_changed: false, own_links: 4 };
  const badges = (changes) => blogBadges({ ...FINE_ROW, ...changes }).map(b => `${b.tone} ${b.text}`);
  assert.deepEqual(badges(), ['g Facts checked', 'g Copyscape 4%', 'n 4 links']);
  assert.deepEqual(badges({ facts_checked: false, text_changed: true, facts_to_look_at: null, copied_percent: null, own_links: 1 }), ['n Facts not checked yet', 'n 1 link']);
  assert.deepEqual(badges({ text_changed: true, copied_changed: true }), ['n Changed since the fact check', 'n Copyscape 4%, changed since', 'n 4 links']);
  assert.deepEqual(badges({ facts_to_look_at: 5, copied_percent: 40, copied_over: true, parts_repeated: 1, own_links: 0, doc_changed: true }),
    ['a Google Doc changed', 'a 5 facts to look at', 'a Copyscape 40%', 'a 1 part repeats our own text', 'a No links to our pages']);
});

test('the phone says where a blog is, at every stage', () => {
  for (const stage of Object.keys(BLOG_STAGES)) assert.ok(blogStatus(stage).label && blogStatus(stage).note, stage);
  assert.equal(blogStatus('wp_draft').label, 'Approved');
});

// ---------------------------------------------------------------- the checks in the review
const schema = new Schema({
  nodes: { doc: { content: 'block+' }, paragraph: { group: 'block', content: 'text*' }, heading: { group: 'block', content: 'text*', attrs: { level: { default: 2 } } }, text: {} },
  marks: { link: { attrs: { href: {} } }, locked: { attrs: { kind: { default: 'fact' } } } }
});
const FEE = 'The online MBA costs INR 500 a month.';
const LONG = 'Most people who study next to a job plan their evenings first and count the free hours of three normal weeks before they pay anything.';
const doc = schema.node('doc', null, [FEE, LONG].map(text => schema.node('paragraph', null, [schema.text(text)])));
const passages = [{ text: LONG.slice(0, -1), words: LONG.split(' ').length }];
const claim = (status) => ({ part: 'body', line: FEE, words: 'costs INR 500', figure: 'INR 500', status, sources: [] });
const done = (textKey, result) => ({ running: false, problem: null, textKey, result });
const FINE = {
  facts: done('text', { claims: [claim('matches')], numbers: [], disagreed: [] }), links: done('text', { links: [] }),
  overlap: done('wording', { words: 30, parts: [] }), copies: done('body', { words: 30, percent: 4, passages: [], matches: [] })
};
const BLOG = {
  title: 'A title', faq: [], seo_title: '', meta_description: '', summary: '', keywords: [{ keyword: 'online MBA', role: 'primary' }],
  text_key: 'text', wording_key: 'wording', body_key: 'body', copyscape: { ready: true, limit: 15 }, ownLinks: [{ url: `${SITE}/a/`, live: true }, { url: `${SITE}/b/`, live: true }]
};
const rowsWith = (checks = {}, blog = {}) => reviewChecks({ blog: { ...BLOG, ...blog }, checks: { ...FINE, ...checks }, doc, described: describeText(doc) });
const rowOf = (key, checks, blog) => {
  const { value, note = '', state } = rowsWith(checks, blog).find(row => row.key === key);
  return [state, value, note];
};

test('"All clear" is only said when everything was checked, for this text, and is fine', () => {
  const rows = rowsWith();
  assert.deepEqual(rows.map(row => [row.name, row.value]), [['Facts', '1 of 1'], ['Copyscape', '4% similar'], ['Overlap with our pages', '0%'], ['Internal links', '2, all live'], ['Keywords', '1 of 1']]);
  assert.deepEqual([inShort(rows).text, notClear(rows)], ['All clear', []]);
  for (const key of ['facts', 'copies', 'overlap']) {
    for (const [why, check, value] of [
      ['never made', null, 'Not checked'], ['it failed', { ...done(null, null), problem: 'Claude is busy.' }, 'Not checked'],
      ['made of an older text', { ...FINE[key], textKey: 'older' }, 'Changed since'], ['still running', { ...FINE[key], running: true }, 'Checking now…']
    ]) {
      const now = rowsWith({ [key]: check });
      assert.deepEqual([rowOf(key, { [key]: check }).slice(0, 2), inShort(now).text], [['open', value], 'Not all checked'], `${key}: ${why}`);
      assert.match(notClear(now).join(), /: (not checked|changed since|checking now)/);
    }
  }
});

test('what a person should look at is said, also when the text changed since', () => {
  const wrong = done('older', { claims: [claim('differs')], numbers: [], disagreed: [] });
  assert.deepEqual(rowOf('facts', { facts: wrong }), ['look', '0 of 1', '1 to look at']);
  const copied = done('body', { words: 30, percent: 80, passages, matches: [{ title: 'Guide', url: 'https://example.test/', percent: 80, passages }] });
  assert.deepEqual(rowOf('copies', { copies: copied }), ['look', '80% similar', 'More than the limit of 15%']);
  const repeated = done('wording', { words: 30, parts: [{ heading: '', faq: false, words: 30, passages, source: { type: 'course', title: 'A page', url: null } }] });
  const [state, , note] = rowOf('overlap', { overlap: repeated });
  assert.deepEqual([state, note], ['look', '1 part repeats text we already have']);
  const rows = rowsWith({ facts: wrong, copies: null });
  assert.deepEqual([inShort(rows).text, notClear(rows)], ['1 to look at', ['Facts: 1 to look at', 'Copyscape: not checked']]);
});

test('why Copyscape has no result is said', () => {
  const notPicked = done('body', { picked: false });
  assert.deepEqual(rowOf('copies', { copies: null }, { copyscape: { ready: false, limit: 15 } }), ['open', 'Not checked', 'Copyscape isn\'t connected yet.']);
  assert.deepEqual(rowOf('copies', { copies: null }), ['open', 'Not checked', '']);
  assert.match(rowOf('copies', { copies: notPicked })[2], /turn/);
  assert.equal(rowOf('copies', { copies: { ...notPicked, running: true } })[1], 'Checking now…');
});

test('links and keywords: none, one that isn\'t live, and one that isn\'t used', () => {
  assert.deepEqual(rowOf('links', {}, { ownLinks: [] }), ['look', 'None', 'The text links to no page of ours']);
  assert.deepEqual(rowOf('links', {}, { ownLinks: [{ url: `${SITE}/a/`, live: true }, { url: `${SITE}/b/`, live: false }] }).slice(0, 2), ['look', '1 of 2 live']);
  assert.deepEqual(rowOf('links', { links: null }, { ownLinks: [{ url: `${SITE}/a/`, live: true }] }), ['ok', '1, live', '']);
  const open = done('text', { links: [{ url: `${SITE}/c/`, title: 'C', type: 'course', line: LONG, words: 'free hours', live: true, dropped: false }] });
  assert.deepEqual(rowOf('links', { links: open }), ['ok', '2, all live', '1 suggestion isn\'t decided yet']);
  assert.deepEqual(rowOf('links', { links: open }, { ownLinks: [] }), ['look', 'None', 'The text links to no page of ours, and 1 suggestion isn\'t decided yet']);
  assert.deepEqual(rowOf('keywords', {}, { keywords: [...BLOG.keywords, { keyword: 'distance MBA', role: 'secondary' }] }), ['look', '1 of 2', 'Not in the text: “distance MBA”']);
});
